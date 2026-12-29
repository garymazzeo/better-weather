/**
 * Owns the current location: finds it, loads and refreshes the page's sections for it, and
 * saves it. The only place that cancels outdated requests and drops late replies.
 * No page access: the caller passes in what this needs from the browser, and shows the
 * results. CONTEXT.md defines location, load, refresh and section.
 */
(function (global) {
  "use strict";

  const STORAGE_KEY = "better-weather-location";
  /** Coming back to the tab refreshes a forecast older than this. */
  const REFRESH_AFTER_MS = 10 * 60000;
  /** How long a location still loading waits for the lookup of another. */
  const MAX_HOLD_MS = 15000;
  /** For forecasts, which go out of date: never use or keep a copy the browser saved. */
  const ALWAYS_FRESH = { cache: "no-store" };

  function roundCoord(n) {
    return Math.round(Number(n) * 10000) / 10000;
  }

  /** @param {object} from - lat and lon, and the zip, or city and state, it was found by */
  function makeLocation(from) {
    return {
      lat: roundCoord(from.lat),
      lon: roundCoord(from.lon),
      zip: from.zip || "",
      city: from.city || "",
      state: from.state || "",
    };
  }

  function query(params) {
    return Object.keys(params)
      .filter(function (name) {
        return params[name] !== "";
      })
      .map(function (name) {
        return name + "=" + encodeURIComponent(params[name]);
      })
      .join("&");
  }

  /**
   * Requests that become outdated together. After cancel, none of their replies reach
   * a part's show or fail, even one that had already arrived.
   * @param {function} fetch
   * @param {function(): Promise} [whenReady] - when replies can be passed on
   */
  function makeRequests(fetch, whenReady) {
    const canceling = new AbortController();
    const signal = canceling.signal;

    /**
     * Request JSON. Rejects if the request fails, takes too long or is canceled.
     * @param {string} url
     * @param {object} [options] - as for fetch
     * @param {number} [timeoutMs]
     */
    function request(url, options, timeoutMs) {
      if (signal.aborted) return Promise.reject(signal.reason);
      /* One for each request, so that a timeout stops only that one */
      const stopping = new AbortController();
      signal.addEventListener("abort", function () {
        stopping.abort(signal.reason);
      });
      const timer =
        timeoutMs &&
        setTimeout(function () {
          stopping.abort(new Error("The request took too long"));
        }, timeoutMs);
      return fetch(url, Object.assign({}, options, { signal: stopping.signal }))
        .then(function (res) {
          return res.json().then(function (data) {
            if (signal.aborted) throw signal.reason;
            if (!res.ok) throw new Error((data && data.error) || res.statusText || "Request failed");
            return data;
          });
        })
        .finally(function () {
          clearTimeout(timer);
        });
    }

    /**
     * Get a part's data, then show it, or call its fail if either goes wrong.
     * @param {object} part - {get(request, load), show(data, load), fail(error, load)}
     * @param {object} [load] - passed on to the part
     */
    function run(part, load) {
      new Promise(function (resolve) {
        resolve(signal.aborted ? null : part.get(request, load));
      })
        .finally(whenReady)
        .then(function (data) {
          if (!signal.aborted) part.show(data, load);
        })
        .catch(function (err) {
          if (!signal.aborted) part.fail(err, load);
        });
    }

    return {
      run: run,
      cancel: function () {
        canceling.abort();
      },
    };
  }

  /**
   * Sections and callbacks receive the load, or refresh, they are for:
   * - location: {lat, lon, zip, city, state}
   * - isRepeat: whether this location was the last one loaded too, so not a new choice
   * - isRefresh: whether the page shows something for this location already
   * - points: what NWS has for the location, from when it is found
   * Sections also receive:
   * - updatedAt: when the section last showed new data for this location, in milliseconds,
   *   or null if it hasn't
   * - getMore(part): gets and shows more data, at any time. The part has get, show and
   *   fail, as a section does. Does nothing once it is outdated. With retryOnReturn, a
   *   part that failed is requested again on the next return to the tab.
   *
   * A new location makes everything before it outdated. A refresh only does so section by
   * section, as each one's new data arrives, so one that fails changes nothing.
   *
   * @param {object} options
   * @param {function} options.fetch
   * @param {Geolocation} options.geolocation
   * @param {Storage|null} options.storage - localStorage, or null if it is blocked
   * @param {function(): number} options.now - the time in milliseconds
   * @param {object[]} options.sections - each {start(load), get(request, load),
   *   show(data, load), fail(error, load)}. Each loads and fails without the others. One
   *   whose show throws has failed. start is called when a load or another try begins,
   *   which can be before the location is found.
   * @param {function(load)} options.onStart - before the sections' start
   * @param {function(load)} options.onFound - before the sections' requests. Can throw if
   *   the location can't be used.
   * @param {function(Error|null, load)} options.onFail - if the location can't be loaded,
   *   or with null after every section has failed
   * @param {function(load)} options.onFinish - after success or failure
   */
  function create(options) {
    /** The latest search for a location, while it is on. */
    let search = null;
    /** Call each when there is no search on. */
    const waiting = [];
    /** The latest load or refresh: {load, startedAt, isFinished}. */
    let current = null;
    /**
     * Each section's progress for the current location: {section, updatedAt, isLoading,
     * hasFailed, requests}. The requests are for its own data, from the latest try.
     */
    let progress = [];
    /**
     * Requests for the current location that aren't outdated, oldest first: {section,
     * requests, retries}. The section is null for those of the load itself. The retries
     * request again what failed, on the next return to the tab.
     */
    let active = [];

    /**
     * Until the lookup of a new location ends, the last one's replies wait: if it is found
     * they are dropped, and if not they are still needed.
     */
    function whenNotSearching() {
      if (!search) return null;
      return new Promise(function (resolve) {
        const timer = setTimeout(resolve, MAX_HOLD_MS);
        waiting.push(function () {
          clearTimeout(timer);
          resolve();
        });
      });
    }

    function endSearch() {
      search = null;
      waiting.splice(0).forEach(function (resolve) {
        resolve();
      });
    }

    function addRequests(section) {
      const requests = makeRequests(options.fetch, whenNotSearching);
      const added = { section: section, requests: requests, retries: [] };
      active.push(added);
      return added;
    }

    /** Cancel a section's requests from before these. */
    function replaceEarlier(latest) {
      const earlier = active.slice(0, active.indexOf(latest)).filter(function (other) {
        return other.section === latest.section;
      });
      earlier.forEach(function (other) {
        other.requests.cancel();
      });
      active = active.filter(function (other) {
        return !earlier.includes(other);
      });
    }

    /** Get and show more for a section. */
    function runMore(added, part, load) {
      added.requests.run(
        {
          get: part.get,
          show: part.show,
          fail: function (err) {
            if (part.retryOnReturn) {
              added.retries.push(function () {
                runMore(added, part, load);
              });
            }
            part.fail(err, load);
          },
        },
        load
      );
    }

    function cancelAll() {
      active.forEach(function (each) {
        each.requests.cancel();
      });
      active = [];
    }

    function hasShownAny() {
      return progress.some(function (each) {
        return each.updatedAt !== null;
      });
    }

    function haveAllFailed() {
      return progress.every(function (each) {
        return each.hasFailed;
      });
    }

    function sectionLoad(each) {
      return Object.assign({}, current.load, { updatedAt: each.updatedAt });
    }

    function startSection(each) {
      /* A try that this one replaces */
      if (each.isLoading && each.requests) each.requests.cancel();
      each.isLoading = true;
      each.hasFailed = false;
      each.requests = null;
      each.section.start(sectionLoad(each));
    }

    function failSection(each, err, load) {
      each.isLoading = false;
      each.hasFailed = true;
      each.section.fail(err, load);
    }

    function requestSection(each) {
      const section = each.section;
      const added = addRequests(section);
      const load = sectionLoad(each);
      load.getMore = function (part) {
        runMore(added, part, load);
      };
      each.requests = added.requests;
      added.requests.run(
        {
          get: section.get,
          show: function (data) {
            section.show(data, load);
            replaceEarlier(added);
            each.updatedAt = options.now();
            each.isLoading = false;
            finishIfDone();
          },
          fail: function (err) {
            failSection(each, err, load);
            finishIfDone();
          },
        },
        load
      );
    }

    /** End the load once no section is loading. Another try afterwards doesn't end it again. */
    function finishIfDone() {
      const isLoading = progress.some(function (each) {
        return each.isLoading;
      });
      if (current.isFinished || isLoading) return;
      current.isFinished = true;
      if (haveAllFailed()) options.onFail(null, current.load);
      options.onFinish(current.load);
    }

    function retrySection(each) {
      if (!each.hasFailed) return;
      startSection(each);
      requestSection(each);
    }

    /** Try again each section, or more for one, that failed. */
    function retryFailed() {
      active.forEach(function (each) {
        each.retries.splice(0).forEach(function (retry) {
          retry();
        });
      });
      progress.forEach(retrySection);
    }

    function save(location) {
      try {
        options.storage.setItem(STORAGE_KEY, JSON.stringify(location));
      } catch (e) {
        /* Blocked or full */
      }
    }

    function readSaved() {
      try {
        const saved = makeLocation(JSON.parse(options.storage.getItem(STORAGE_KEY)));
        return isFinite(saved.lat) && isFinite(saved.lon) ? saved : null;
      } catch (e) {
        /* None, blocked or unreadable */
        return null;
      }
    }

    function start(location, isRepeat) {
      const isRefresh = isRepeat && hasShownAny();
      if (!isRefresh) {
        cancelAll();
        progress = options.sections.map(function (section) {
          return {
            section: section,
            updatedAt: null,
            isLoading: false,
            hasFailed: false,
            requests: null,
          };
        });
      }
      const own = addRequests(null);
      replaceEarlier(own);
      const load = {
        location: location,
        isRepeat: isRepeat,
        isRefresh: isRefresh,
        /* For trying a section again after a refresh that can't get new ones */
        points: isRefresh ? current.load.points : null,
      };
      current = { load: load, startedAt: options.now(), isFinished: false };

      options.onStart(load);
      progress.forEach(startSection);
      own.requests.run({
        get: function (request) {
          const position = query({ lat: location.lat, lon: location.lon });
          return request("api/points.php?" + position, ALWAYS_FRESH);
        },
        show: function (points) {
          load.points = points;
          options.onFound(load);
          save(location);
          progress.forEach(requestSection);
        },
        fail: function (err) {
          progress.forEach(function (each) {
            failSection(each, err, sectionLoad(each));
          });
          current.isFinished = true;
          options.onFail(err, load);
          options.onFinish(load);
        },
      });
    }

    /** Load the current location again, all of it. */
    function startAgain() {
      start(current.load.location, true);
    }

    /** Find a location, then load it. What is on the page stays until then. */
    function find(get, onFail) {
      if (search) search.cancel();
      search = makeRequests(options.fetch);
      search.run({
        get: get,
        show: function (found) {
          start(makeLocation(found), false);
          endSearch();
        },
        fail: function (err) {
          onFail(err);
          endSearch();
        },
      });
    }

    return {
      /** Load the location saved on the last visit, if there is one. */
      openSaved: function () {
        const saved = readSaved();
        if (saved) start(saved, false);
      },

      /**
       * @param {object} params - {zip}, or {city, state}
       * @param {function(Error)} onFail - if it can't be found
       */
      choose: function (params, onFail) {
        find(function (request) {
          return request("api/geocode.php?" + query(params)).then(function (geo) {
            return Object.assign({}, params, { lat: geo.lat, lon: geo.lon });
          });
        }, onFail);
      },

      /** @param {function(Error)} onFail - if the visitor's position isn't available */
      chooseCurrentPosition: function (onFail) {
        find(function () {
          return new Promise(function (resolve, reject) {
            options.geolocation.getCurrentPosition(resolve, reject, {
              enableHighAccuracy: false,
              timeout: 15000,
              maximumAge: 600000,
            });
          }).then(function (position) {
            return { lat: position.coords.latitude, lon: position.coords.longitude };
          });
        }, onFail);
      },

      /** Load everything for the current location again, after a load or refresh failed. */
      retry: function () {
        if (current && current.isFinished) startAgain();
      },

      /** @param {object} section - one of options.sections. Does nothing unless it failed. */
      retrySection: function (section) {
        progress
          .filter(function (each) {
            return each.section === section;
          })
          .forEach(retrySection);
      },

      /**
       * When the visitor returns, load everything again if it is old or it all failed. If
       * not, only try again the sections that failed, and parts that have retryOnReturn.
       */
      refreshIfNeeded: function () {
        if (!current) return;
        const isOld = options.now() - current.startedAt >= REFRESH_AFTER_MS;
        if (current.isFinished && (isOld || haveAllFailed())) startAgain();
        else retryFailed();
      },
    };
  }

  global.BetterWeatherLocation = { create: create };
})(typeof window !== "undefined" ? window : this);

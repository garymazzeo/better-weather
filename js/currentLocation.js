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
   */
  function makeRequests(fetch) {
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
     * @returns {Promise} what show returns. Rejects only if the part has no fail.
     */
    function run(part, load) {
      return new Promise(function (resolve) {
        resolve(signal.aborted ? null : part.get(request, load));
      })
        .then(function (data) {
          return signal.aborted ? null : part.show(data, load);
        })
        .catch(function (err) {
          if (signal.aborted) return null;
          if (!part.fail) throw err;
          return part.fail(err, load);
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
   * - isRefresh: whether the forecast on the page is for this location already
   * - points: what NWS has for the location, from when it is found
   * - getMore(part): only for sections. Gets and shows more data, at any time. The part
   *   has get, show and fail, as a section does. Does nothing once it is outdated. With
   *   retryOnReturn, a part that failed is requested again on the next return to the tab.
   *
   * A new location makes everything before it outdated. A refresh only does so section by
   * section, as each one's new data arrives, so one that fails changes nothing.
   *
   * @param {object} options
   * @param {function} options.fetch
   * @param {Geolocation} options.geolocation
   * @param {Storage|null} options.storage - localStorage, or null if it is blocked
   * @param {function(): number} options.now - the time in milliseconds
   * @param {object[]} options.sections - each {get(request, load), show(data, load),
   *   fail(error, load)}. The load waits for a section without fail, and fails if it does.
   *   A show that returns false makes the next return to the tab refresh.
   * @param {function(load)} options.onStart
   * @param {function(load)} options.onFound - before the sections' requests. Can throw.
   * @param {function(Error, load)} options.onFail
   * @param {function(load)} options.onFinish - after success or failure
   */
  function create(options) {
    /** The latest search for a location, which the forecast on the page doesn't wait for. */
    let search = null;
    /** The latest load or refresh: {location, startedAt, isFinished, hasFailed}. */
    let current = null;
    /**
     * Requests for the current location that aren't outdated, oldest first: {section,
     * requests, retries}. The section is null for those of the load itself. The retries
     * request again what failed, on the next return to the tab.
     */
    let active = [];

    function addRequests(section) {
      const added = { section: section, requests: makeRequests(options.fetch), retries: [] };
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
            return part.fail(err, load);
          },
        },
        load
      );
    }

    function retryFailed() {
      active.forEach(function (each) {
        each.retries.splice(0).forEach(function (retry) {
          retry();
        });
      });
    }

    function cancelAll() {
      active.forEach(function (each) {
        each.requests.cancel();
      });
      active = [];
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

    function start(location, isRefresh) {
      if (!isRefresh) cancelAll();
      const own = addRequests(null);
      replaceEarlier(own);
      const status = {
        location: location,
        startedAt: options.now(),
        isFinished: false,
        hasFailed: false,
      };
      current = status;
      const load = { location: location, isRefresh: isRefresh, points: null };

      function finish(hasFailed) {
        status.isFinished = true;
        status.hasFailed = hasFailed;
      }

      function fail(err) {
        finish(true);
        options.onFail(err, load);
        options.onFinish(load);
      }

      function loadSection(section) {
        const added = addRequests(section);
        const sectionLoad = Object.assign({}, load, {
          getMore: function (part) {
            runMore(added, part, sectionLoad);
          },
        });
        const part = {
          get: section.get,
          show: function (data) {
            replaceEarlier(added);
            return section.show(data, sectionLoad);
          },
          fail: section.fail,
        };
        return added.requests.run(part, sectionLoad);
      }

      function loadSections() {
        const required = [];
        options.sections.forEach(function (section) {
          const shown = loadSection(section);
          if (!section.fail) required.push(shown);
        });
        own.requests.run({
          get: function () {
            return Promise.all(required);
          },
          show: function (results) {
            save(location);
            finish(results.includes(false));
            options.onFinish(load);
          },
          fail: fail,
        });
      }

      options.onStart(load);
      own.requests.run({
        get: function (request) {
          const position = query({ lat: location.lat, lon: location.lon });
          return request("api/points.php?" + position, ALWAYS_FRESH);
        },
        show: function (points) {
          load.points = points;
          options.onFound(load);
          loadSections();
        },
        fail: fail,
      });
    }

    /** Find a location, then load it. The current one stays until then. */
    function find(get, onFail) {
      if (search) search.cancel();
      search = makeRequests(options.fetch);
      search.run({
        get: get,
        show: function (found) {
          start(makeLocation(found), false);
        },
        fail: onFail,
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

      /**
       * When the visitor returns, refresh if the forecast is old or failed. If not, only
       * request again the parts that failed and have retryOnReturn.
       */
      refreshIfNeeded: function () {
        if (!current || !current.isFinished) return;
        const isOld = options.now() - current.startedAt >= REFRESH_AFTER_MS;
        if (isOld || current.hasFailed) start(current.location, true);
        else retryFailed();
      },
    };
  }

  global.BetterWeatherLocation = { create: create };
})(typeof window !== "undefined" ? window : this);

/**
 * The Radar section: the past hour of radar on a map around the location, with its time,
 * play button, slider, legend and map credits. Gets nothing until it is close to being on
 * screen. The map itself is in js/radarMap.js.
 */
(function (global) {
  "use strict";

  /** How close to the screen the section is before it loads */
  const NEAR_MARGIN = "300px";
  const TIMES_TIMEOUT_MS = 15000;
  /** After this the radar shows without the base map, which is added if it still comes */
  const STYLE_WAIT_MS = 4000;
  /** Playing the past hour takes this long, and then rests on the latest image */
  const PLAY_MS = 3500;
  const REST_MS = 1600;
  const CREDITS_MS = 5000;
  /** NWS removes images after about 2 hours, and then answers with empty ones. */
  const REFRESH_AFTER_MS = 10 * 60000;
  const CHECK_AGE_MS = 60000;
  /** An image older than this could be from another day, so its time says which */
  const OLD_MS = 6 * 3600000;

  function wait(ms) {
    return new Promise(function (resolve) {
      setTimeout(resolve, ms);
    });
  }

  /**
   * @param {object} options
   * @param {function(string): HTMLElement} options.$ - finds an element by id
   * @param {function} options.fetch
   * @param {function(): number} options.now - the time in milliseconds
   * @param {function(): Promise<function>} options.loadMap - gets createMap of js/radarMap.js
   * @param {function(): boolean} options.isDark
   * @param {function(function)} options.onThemeChange
   * @param {function} options.IntersectionObserver
   */
  function create(options) {
    const $ = options.$;
    const Images = global.BetterWeatherRadarImages;
    const Style = global.BetterWeatherRadarStyle;

    /**
     * One location's time on the page, or null: {location, region, state, map, hasBaseMap,
     * times, updatedAt, shown, isPlaying, turn, update}. The state is "waiting" to be near
     * the screen, "loading", "open" or "failed". The times are those of the images, oldest
     * first, from updatedAt. Shown is the one chosen, which can still be loading. The turn
     * changes whenever playing starts or stops, and update with each refresh, so that what
     * was waiting for the last one can tell.
     */
    let visit = null;
    let isNear = false;

    const nearObserver = new options.IntersectionObserver(
      function (entries) {
        isNear = entries[entries.length - 1].isIntersecting;
        if (!visit) return;
        if (isNear && visit.state === "waiting") open(visit);
        refreshIfOld();
        /* No one is watching */
        if (!isNear && visit.isPlaying) pause();
      },
      { rootMargin: NEAR_MARGIN }
    );

    /* ---- Requests ---- */

    function getTimes(region) {
      const timeout = { signal: AbortSignal.timeout(TIMES_TIMEOUT_MS), cache: "no-store" };
      return options
        .fetch(Images.timesUrl(region), timeout)
        .then(function (res) {
          if (!res.ok) throw new Error("Radar times request failed");
          return res.text();
        })
        .then(function (xml) {
          const times = Images.chooseTimes(Images.readTimes(xml));
          if (!times.length) throw new Error("No radar images");
          return times;
        });
    }

    /** The base maps loaded so far, by address */
    const baseStyles = {};

    function getStyle(isDark) {
      const url = Style.styleUrl(isDark);
      if (baseStyles[url]) return Promise.resolve(Style.buildStyle(baseStyles[url], isDark));
      return options
        .fetch(url)
        .then(function (res) {
          if (!res.ok) throw new Error("Base map request failed");
          return res.json();
        })
        .then(function (base) {
          baseStyles[url] = base;
          return Style.buildStyle(base, isDark);
        });
    }

    /** Change the map's style, unless the theme or location is no longer the same. */
    function useStyle(mine, style, isDark) {
      if (visit !== mine || !mine.map || options.isDark() !== isDark) return;
      mine.hasBaseMap = !!style;
      mine.map.setStyle(style || Style.buildStyle(null, isDark));
    }

    /** Get the map's style for the theme. */
    function updateStyle(mine) {
      const isDark = options.isDark();
      getStyle(isDark).then(
        function (style) {
          useStyle(mine, style, isDark);
        },
        function (err) {
          console.warn(err);
          useStyle(mine, null, isDark);
        }
      );
    }

    /* ---- What the section shows ---- */

    function setNote(message) {
      $("radar-note-text").textContent = message;
      $("radar-note").hidden = !message;
    }

    function clock(time) {
      const format = {
        timeZone: visit.location.timeZone,
        hour: "numeric",
        minute: "2-digit",
        timeZoneName: "short",
      };
      const date = new Date(time);
      if (options.now() - date.getTime() > OLD_MS) format.weekday = "short";
      return new Intl.DateTimeFormat("en-US", format).format(date);
    }

    function drawControls() {
      const times = visit.times;
      const index = times.indexOf(visit.shown);
      const at = clock(visit.shown);
      const age = Math.round((Date.parse(times[times.length - 1]) - Date.parse(visit.shown)) / 60000);

      const slider = $("radar-slider");
      slider.max = String(times.length - 1);
      slider.value = String(index);
      slider.setAttribute("aria-valuetext", at + ", " + (age ? age + " minutes earlier" : "latest"));
      slider.disabled = times.length < 2;

      const play = $("radar-play");
      play.disabled = times.length < 2;
      play.setAttribute("aria-label", visit.isPlaying ? "Pause" : "Play the past hour");
      play.classList.toggle("radar__play--playing", visit.isPlaying);
    }

    function setWaiting(isWaiting) {
      $("section-radar").classList.toggle("radar--waiting", isWaiting);
    }

    function reset() {
      $("section-radar").classList.remove("radar--failed");
      setWaiting(false);
      setNote("");
      $("radar-time").textContent = "";
      $("radar-slider").disabled = true;
      $("radar-play").disabled = true;
    }

    function removeMap(mine) {
      mine.turn++;
      mine.isPlaying = false;
      if (mine.map) mine.map.remove();
      mine.map = null;
    }

    function fail(mine, message) {
      removeMap(mine);
      mine.state = "failed";
      reset();
      /* What has the focus is about to be hidden */
      if ($("radar-card").contains(document.activeElement)) $("radar-heading").focus();
      $("section-radar").classList.add("radar--failed");
      setNote(message);
    }

    /** Say so if images are missing, which would look like no rain. */
    function checkImages(mine) {
      if (visit !== mine || !mine.map) return;
      function count(isTrue) {
        return mine.times.filter(isTrue).length;
      }
      const failed = count((time) => mine.map.hasFailed(time));
      if (!failed) return;
      if (mine.map.hasImages()) {
        setNote("Some radar images couldn't load, so rain could be missing from the map.");
      } else if (count((time) => mine.map.isReady(time)) === failed) {
        fail(mine, "Couldn't load the radar.");
      }
    }

    /* ---- Images ---- */

    /** Choose an image. The last one stays on the map, with its time, until it has loaded. */
    function show(time) {
      const mine = visit;
      mine.shown = time;
      mine.map.load(time);
      drawControls();
      setWaiting(!mine.map.isReady(time));
      mine.map.whenReady(time).then(function () {
        if (visit !== mine || !mine.map) return;
        if (mine.shown === time) {
          setWaiting(false);
          mine.map.show(time);
          $("radar-time").textContent = clock(time);
        }
        checkImages(mine);
      });
    }

    function loadPastHour() {
      visit.times.forEach(function (time) {
        visit.map.load(time);
      });
    }

    function pause() {
      visit.turn++;
      visit.isPlaying = false;
      setWaiting(!visit.map.isReady(visit.shown));
      drawControls();
    }

    function play() {
      visit.turn++;
      visit.isPlaying = true;
      loadPastHour();
      drawControls();
      const isAtEnd = visit.shown === visit.times[visit.times.length - 1];
      playNext(isAtEnd ? visit.times[0] : visit.shown);
    }

    /** Show an image once it has loaded, and then those after it. */
    function playNext(time) {
      const mine = visit;
      const turn = mine.turn;
      function isOver() {
        return visit !== mine || mine.turn !== turn;
      }
      setWaiting(!mine.map.isReady(time));
      mine.map
        .whenReady(time)
        .then(function () {
          if (isOver()) return null;
          show(time);
          const isLatest = time === mine.times[mine.times.length - 1];
          return wait(isLatest ? REST_MS : PLAY_MS / mine.times.length);
        })
        .then(function () {
          if (isOver()) return;
          playNext(mine.times[(mine.times.indexOf(time) + 1) % mine.times.length]);
        });
    }

    /** Load the section, now that it is close to being on screen. */
    function open(mine) {
      mine.state = "loading";
      const isDark = options.isDark();
      const styling = getStyle(isDark).catch(function (err) {
        console.warn(err);
        return null;
      });
      const waitForStyle = Promise.race([styling, wait(STYLE_WAIT_MS)]);
      Promise.all([getTimes(mine.region), options.loadMap(), waitForStyle])
        .then(function (loaded) {
          if (visit !== mine) return;
          const createMap = loaded[1];
          const style = loaded[2];
          mine.times = loaded[0];
          mine.hasBaseMap = !!style;
          mine.map = createMap({
            container: $("radar-map"),
            location: mine.location,
            style: style || Style.buildStyle(null, isDark),
            tileUrl: function (time) {
              return Images.tileUrl(mine.region, time);
            },
            onTop: ["radar-title", "radar-legend-area", "radar-controls"].map($),
            onImageError: function () {
              checkImages(mine);
            },
            onDrag: function () {
              showCredits(false);
            },
          });
          mine.state = "open";
          mine.updatedAt = options.now();
          /* The base map can still come, and the theme can have changed */
          if (options.isDark() !== isDark) updateStyle(mine);
          else if (!style) {
            styling.then(function (late) {
              if (late) useStyle(mine, late, isDark);
            });
          }
          show(mine.times[mine.times.length - 1]);
        })
        .catch(function (err) {
          console.warn(err);
          if (visit === mine) fail(mine, "Couldn't load the radar.");
        });
    }

    /** Get the newest images. The map stays as it is, and shows the old ones until then. */
    function refresh(mine) {
      const update = ++mine.update;
      mine.updatedAt = options.now();
      function isOutdated() {
        return visit !== mine || !mine.map || mine.update !== update;
      }

      /** Wait for the images that are about to show, which someone can change meanwhile. */
      function useTimes(times) {
        if (isOutdated()) return null;
        const latest = times[times.length - 1];
        const next = findReplacement(mine, times);
        const missing = [latest, next].find(function (time) {
          mine.map.load(time);
          return !mine.map.isReady(time);
        });
        if (missing) {
          return mine.map.whenReady(missing).then(function () {
            return useTimes(times);
          });
        }
        if (mine.map.hasFailed(latest)) {
          mine.map.keepOnly(mine.times);
          throw new Error("The latest radar image couldn't load");
        }
        mine.times = times;
        setNote("");
        show(next);
        mine.map.show(next);
        mine.map.keepOnly(times);
        if (mine.isPlaying) play();
        return null;
      }

      if (!mine.hasBaseMap) updateStyle(mine);
      getTimes(mine.region)
        .then(useTimes)
        .catch(function (err) {
          console.warn(err);
          if (!isOutdated()) setNote("Couldn't update the radar.");
        });
    }

    /** The time to show instead of the one that is chosen now. */
    function findReplacement(mine, times) {
      const isLatest = mine.shown === mine.times[mine.times.length - 1];
      if (isLatest && !mine.isPlaying) return times[times.length - 1];
      const shownAt = Date.parse(mine.shown);
      return times.reduce(function (a, b) {
        return Math.abs(Date.parse(b) - shownAt) < Math.abs(Date.parse(a) - shownAt) ? b : a;
      });
    }

    /** For a tab that stays open. The forecast only refreshes when someone returns to it. */
    function refreshIfOld() {
      if (!visit || visit.state !== "open" || !isNear) return;
      if (document.visibilityState === "hidden") return;
      if (options.now() - visit.updatedAt >= REFRESH_AFTER_MS) refresh(visit);
    }

    /* ---- Legend and credits ---- */

    function showCredits(isShown) {
      $("radar-credits-button").setAttribute("aria-expanded", String(isShown));
      $("radar-credits-text").classList.toggle("radar__credits-text--folded", !isShown);
    }

    /** Fold the credits a while after they come on screen, unless someone is using them. */
    function foldCreditsLater() {
      let hasStarted = false;
      let isTouched = false;
      $("radar-credits-button").addEventListener("click", function () {
        isTouched = true;
        showCredits($("radar-credits-button").getAttribute("aria-expanded") !== "true");
      });
      new options.IntersectionObserver(function (entries, observer) {
        if (hasStarted || !entries[entries.length - 1].isIntersecting) return;
        hasStarted = true;
        observer.disconnect();
        wait(CREDITS_MS).then(function () {
          const hasFocus = $("radar-credits-text").contains(document.activeElement);
          if (!isTouched && !hasFocus) showCredits(false);
        });
      }).observe($("radar-credits"));
    }

    $("radar-play").addEventListener("click", function () {
      if (!visit || !visit.map) return;
      if (visit.isPlaying) pause();
      else play();
    });
    $("radar-slider").addEventListener("input", function () {
      if (!visit || !visit.map) return;
      /* Read first, as pausing sets it */
      const time = visit.times[Number($("radar-slider").value)];
      pause();
      loadPastHour();
      show(time);
    });
    $("radar-legend-button").addEventListener("click", function () {
      const isOpen = $("radar-legend").hidden;
      $("radar-legend").hidden = !isOpen;
      $("radar-legend-button").setAttribute("aria-expanded", String(isOpen));
      /* It covers other signs now */
      if (visit && visit.map) visit.map.updateSigns();
    });
    options.onThemeChange(function () {
      if (visit && visit.map) updateStyle(visit);
    });
    setInterval(refreshIfOld, CHECK_AGE_MS);
    showCredits(true);
    foldCreditsLater();
    $("section-radar").hidden = true;

    return {
      /**
       * Show the radar around a location, or get the newest images if it already is.
       * @param {object} location - {lat, lon, timeZone}
       */
      show: function (location) {
        const isSame = visit && visit.location.lat === location.lat && visit.location.lon === location.lon;
        if (isSame && visit.state === "open") return refresh(visit);
        if (isSame && visit.state !== "failed") return;
        if (visit) removeMap(visit);
        visit = {
          location: location,
          region: Images.regionFor(location.lat, location.lon),
          state: "waiting",
          map: null,
          hasBaseMap: false,
          times: [],
          updatedAt: null,
          shown: null,
          isPlaying: false,
          turn: 0,
          update: 0,
        };
        reset();
        $("section-radar").hidden = false;
        if (!visit.region) {
          fail(visit, "This location has no radar coverage.");
          return;
        }
        $("radar-time").textContent = "Loading…";
        /* Reports where the section is now, which can differ from the last time */
        nearObserver.unobserve($("section-radar"));
        nearObserver.observe($("section-radar"));
      },

      /** Remove the radar, as another location is about to load. */
      clear: function () {
        if (visit) removeMap(visit);
        visit = null;
        reset();
        $("section-radar").hidden = true;
      },
    };
  }

  global.BetterWeatherRadar = { create: create };
})(typeof window !== "undefined" ? window : globalThis);

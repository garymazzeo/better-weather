/**
 * The map of the Radar section, drawn by MapLibre. Loads MapLibre only when asked to.
 */
(function (global) {
  "use strict";

  /**
   * Of the files in js/vendor, for their addresses: browsers keep scripts for 30 days, and
   * the deploy only adds versions to the links in index.html. A test checks that it is right.
   */
  const VERSION = "6.23.1";
  const FILES = "js/vendor/maplibre-gl";
  /** Shows about 180 miles across on a phone */
  const REGIONAL_ZOOM = 6.3;
  const MIN_ZOOM = 3;
  /** A town and its main roads. The radar has no more detail. */
  const MAX_ZOOM = 10;
  /**
   * The radar is a grid of about 1 km, which images for this zoom show nearly in full.
   * Enlarging those blends the squares, and zooming in needs no new images.
   */
  const RADAR_MAX_ZOOM = 6;
  const RADAR_OPACITY = 0.8;

  /** Farther than this from the middle, in pixels, the location has a button to return to it */
  const AWAY_DISTANCE = 20;
  const RETURN_ICON =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="6"/>' +
    '<circle cx="12" cy="12" r="1.5"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/></svg>';

  let loading = null;

  function fileUrl(end) {
    return new URL(FILES + end + "?v=" + VERSION, document.baseURI).href;
  }

  function loadStyles() {
    return new Promise(function (resolve, reject) {
      const link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = fileUrl(".css");
      link.onload = resolve;
      link.onerror = function () {
        link.remove();
        reject(new Error("Map styles failed to load"));
      };
      /* Before the page's own, which change some of it */
      document.head.prepend(link);
    });
  }

  /** Get the function that makes a map. Tries again if it failed before. */
  function load() {
    if (!loading) {
      loading = Promise.all([import(fileUrl(".js")), loadStyles()]).then(function (loaded) {
        const maplibre = loaded[0];
        maplibre.setWorkerUrl(fileUrl("-worker.js"));
        return function (options) {
          return createMap(maplibre, options);
        };
      });
      loading.catch(function () {
        loading = null;
      });
    }
    return loading;
  }

  /** A button for the map that moves it back to a point, and shows only while it is away. */
  function returnControl(center) {
    const box = document.createElement("div");
    box.className = "maplibregl-ctrl maplibregl-ctrl-group radar__return";
    box.hidden = true;
    const button = document.createElement("button");
    button.type = "button";
    button.title = "Back to forecast location";
    button.setAttribute("aria-label", button.title);
    button.innerHTML = RETURN_ICON;
    box.appendChild(button);

    return {
      onAdd: function (map) {
        map.on("move", function () {
          const canvas = map.getCanvas();
          const point = map.project(center);
          const x = point.x - canvas.clientWidth / 2;
          const y = point.y - canvas.clientHeight / 2;
          const isAway = Math.hypot(x, y) > AWAY_DISTANCE;
          /* The button is about to be hidden */
          if (!isAway && document.activeElement === button) map.getCanvas().focus();
          box.hidden = !isAway;
        });
        button.addEventListener("click", function () {
          map.easeTo({ center: center });
        });
        return box;
      },
      onRemove: function () {
        box.remove();
      },
    };
  }

  /**
   * @param {object} maplibre
   * @param {object} options
   * @param {HTMLElement} options.container
   * @param {object} options.location - {lat, lon}, which the marker shows
   * @param {object} options.style - from js/radarStyle.js
   * @param {function(string): string} options.tileUrl - address of the images for a time
   * @param {HTMLElement[]} options.onTop - what covers parts of the map
   * @param {function} options.onImageError
   * @param {function} options.onDrag - when someone starts to
   */
  function createMap(maplibre, options) {
    const center = [options.location.lon, options.location.lat];
    /** The images asked for, by time: {id, loaded, failed}, with the number of tiles */
    const images = new Map();
    /** {time, resolve} for each wait for an image */
    let waiting = [];
    let shown = null;
    let isStyleReady = false;

    const map = new maplibre.Map({
      container: options.container,
      style: options.style,
      center: center,
      zoom: REGIONAL_ZOOM,
      minZoom: MIN_ZOOM,
      maxZoom: MAX_ZOOM,
      /* One finger scrolls the page, and two move the map */
      cooperativeGestures: true,
      dragRotate: false,
      pitchWithRotate: false,
      touchPitch: false,
      /* The credits are below the map, in index.html */
      attributionControl: false,
      locale: { "Map.Title": "Radar map", "Marker.Title": "Forecast location" },
    });
    map.touchZoomRotate.disableRotation();
    map.keyboard.disableRotation();
    map.addControl(new maplibre.NavigationControl({ showCompass: false }), "top-right");
    map.addControl(returnControl(center), "top-right");
    /* Its color is in css/styles.css */
    new maplibre.Marker({ color: "currentColor" }).setLngLat(center).addTo(map);

    const updateSigns = global.BetterWeatherRadarSigns.follow(map, function () {
      const origin = options.container.getBoundingClientRect();
      const ownParts = options.container.querySelectorAll(".maplibregl-ctrl-group:not([hidden]), .maplibregl-marker");
      return options.onTop.concat(Array.from(ownParts)).map(function (el) {
        const box = el.getBoundingClientRect();
        return [
          box.left - origin.left,
          box.top - origin.top,
          box.right - origin.left,
          box.bottom - origin.top,
        ];
      });
    });

    function addImage(time) {
      const image = images.get(time);
      if (!isStyleReady || map.getSource(image.id)) return;
      map.addSource(image.id, {
        type: "raster",
        tiles: [options.tileUrl(time)],
        tileSize: 512,
        maxzoom: RADAR_MAX_ZOOM,
      });
      const layer = {
        id: image.id,
        type: "raster",
        source: image.id,
        paint: {
          /* Loads even if it can't be seen */
          "raster-opacity": time === shown ? RADAR_OPACITY : 0,
          "raster-opacity-transition": { duration: 0 },
          "raster-fade-duration": 0,
          "raster-resampling": "linear",
        },
      };
      const above = global.BetterWeatherRadarStyle.RADAR_BEFORE;
      map.addLayer(layer, map.getLayer(above) ? above : undefined);
    }

    function isReady(time) {
      const image = images.get(time);
      return !!image && !!map.getSource(image.id) && map.isSourceLoaded(image.id);
    }

    function answerWaiting() {
      const ready = waiting.filter(function (each) {
        return isReady(each.time);
      });
      waiting = waiting.filter(function (each) {
        return !ready.includes(each);
      });
      ready.forEach(function (each) {
        each.resolve();
      });
    }

    function findImage(id) {
      return Array.from(images.values()).find(function (image) {
        return image.id === id;
      });
    }

    map.on("style.load", function () {
      isStyleReady = true;
      images.forEach(function (image, time) {
        addImage(time);
      });
    });
    map.on("sourcedata", function (e) {
      const image = findImage(e.sourceId);
      if (!image) return;
      const state = e.tile && e.tile.state;
      if (state === "loaded") image.loaded++;
      /* There is no error event for one that wasn't found */
      if (state === "errored") {
        image.failed++;
        options.onImageError();
      }
      answerWaiting();
    });
    map.on("idle", answerWaiting);
    map.on("error", function (e) {
      const image = findImage(e.sourceId);
      if (!image) {
        /* From the base map, which the radar can do without */
        console.warn(e.error);
        return;
      }
      image.failed++;
      options.onImageError();
      answerWaiting();
    });
    map.on("dragstart", options.onDrag);

    return {
      /** Get the images for a time, without showing them. */
      load: function (time) {
        if (!images.has(time)) images.set(time, { id: "radar-" + time, loaded: 0, failed: 0 });
        addImage(time);
      },
      /** Show the images for a time instead of those for another. */
      show: function (time) {
        shown = time;
        images.forEach(function (image, other) {
          if (!map.getLayer(image.id)) return;
          map.setPaintProperty(image.id, "raster-opacity", other === time ? RADAR_OPACITY : 0);
        });
      },
      /** Remove the images for all other times. */
      keepOnly: function (times) {
        images.forEach(function (image, time) {
          if (times.includes(time)) return;
          images.delete(time);
          if (map.getLayer(image.id)) map.removeLayer(image.id);
          if (map.getSource(image.id)) map.removeSource(image.id);
        });
        /* The rest won't load any more */
        waiting = waiting.filter(function (each) {
          if (images.has(each.time)) return true;
          each.resolve();
          return false;
        });
      },
      /** Whether the images for a time have all loaded, or failed. */
      isReady: isReady,
      whenReady: function (time) {
        return new Promise(function (resolve) {
          waiting.push({ time: time, resolve: resolve });
          answerWaiting();
        });
      },
      hasFailed: function (time) {
        const image = images.get(time);
        return !!image && image.failed > 0;
      },
      /** Whether any image has loaded. */
      hasImages: function () {
        return Array.from(images.values()).some(function (image) {
          return image.loaded > 0;
        });
      },
      /** Move signs out from under what covers the map, after that changes. */
      updateSigns: updateSigns,
      setStyle: function (style) {
        isStyleReady = false;
        map.setStyle(style, { diff: false });
      },
      remove: function () {
        map.remove();
      },
    };
  }

  global.BetterWeatherRadarMap = { load: load };
})(typeof window !== "undefined" ? window : this);

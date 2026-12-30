/**
 * Makes sure that every interstate on the radar map has a sign. MapLibre places signs along
 * the pieces of road in each map tile, and at some zooms none of the pieces is right for one,
 * or town names are in the way.
 */
(function (global) {
  "use strict";

  /** Half a sign, in pixels */
  const MARGIN = 13;
  /** Between the points of a road that are tried, in pixels */
  const STEP = 15;
  /** Checking for other labels takes time, so only this many of the best points */
  const MAX_CHECKS = 40;

  /**
   * What is left of a box without the parts that others cover. Boxes are
   * [left, top, right, bottom].
   */
  function clearAreas(whole, covers) {
    return covers.reduce(
      function (areas, cover) {
        return areas.flatMap(function (area) {
          const left = Math.max(area[0], cover[0]);
          const top = Math.max(area[1], cover[1]);
          const right = Math.min(area[2], cover[2]);
          const bottom = Math.min(area[3], cover[3]);
          if (left >= right || top >= bottom) return [area];
          return [
            [area[0], area[1], area[2], top],
            [area[0], bottom, area[2], area[3]],
            [area[0], top, left, bottom],
            [right, top, area[2], bottom],
          ].filter(function (part) {
            return part[0] < part[2] && part[1] < part[3];
          });
        });
      },
      [whole]
    );
  }

  function isInside(point, area) {
    return (
      point[0] >= area[0] && point[0] <= area[2] && point[1] >= area[1] && point[1] <= area[3]
    );
  }

  /** The part of a line between two points that is in an area, or null. */
  function clip(from, to, area) {
    let start = 0;
    let end = 1;
    for (let axis = 0; axis < 2; axis++) {
      const change = to[axis] - from[axis];
      const low = area[axis] - from[axis];
      const high = area[axis + 2] - from[axis];
      if (change === 0) {
        if (low > 0 || high < 0) return null;
      } else {
        start = Math.max(start, Math.min(low / change, high / change));
        end = Math.min(end, Math.max(low / change, high / change));
      }
    }
    if (start > end) return null;
    return [start, end].map(function (part) {
      return [from[0] + (to[0] - from[0]) * part, from[1] + (to[1] - from[1]) * part];
    });
  }

  /**
   * Where on a road to put its sign: close to the middle of the map, and clear of other
   * labels if there is such a point.
   * @param {number[][][]} lines - the road's pieces, as [x, y] points
   * @param {number[][]} areas - where on the map a sign can go
   * @param {function(number[]): boolean} isFree - whether a point has no other label
   * @returns {number[]|null} null if the road isn't in the areas
   */
  function choosePoint(lines, areas, isFree) {
    const points = [];
    lines.forEach(function (line) {
      for (let i = 1; i < line.length; i++) {
        areas.forEach(function (area) {
          const part = clip(line[i - 1], line[i], area);
          if (!part) return;
          const dx = part[1][0] - part[0][0];
          const dy = part[1][1] - part[0][1];
          /* An even number, so that the middle is one of the points */
          const count = 2 * Math.ceil(Math.hypot(dx, dy) / STEP / 2) || 1;
          for (let n = 0; n <= count; n++) {
            points.push([part[0][0] + (dx * n) / count, part[0][1] + (dy * n) / count]);
          }
        });
      }
    });
    if (!points.length) return null;
    const middleX = (Math.min(...areas.map((a) => a[0])) + Math.max(...areas.map((a) => a[2]))) / 2;
    const middleY = (Math.min(...areas.map((a) => a[1])) + Math.max(...areas.map((a) => a[3]))) / 2;
    function distance(point) {
      return Math.hypot(point[0] - middleX, point[1] - middleY);
    }
    points.sort(function (a, b) {
      return distance(a) - distance(b);
    });
    /* Spread over all of them */
    const every = Math.ceil(points.length / MAX_CHECKS);
    const free = points.find(function (point, i) {
      return i % every === 0 && isFree(point);
    });
    return free || points[0];
  }

  /**
   * Add signs to a map whenever it comes to rest.
   * @param {object} map - from MapLibre, with a style from js/radarStyle.js
   * @param {function(): number[][]} getCovers - the boxes on top of the map
   * @returns {function} to call after those change
   */
  function follow(map, getCovers) {
    const SIGNS = global.BetterWeatherRadarStyle.SIGNS;
    /** The added signs, by highway number: {ref, lngLat}. They don't move other signs. */
    let extras = new Map();
    let isOutdated = true;

    function getAreas() {
      const canvas = map.getCanvas();
      const size = [MARGIN, MARGIN, canvas.clientWidth - MARGIN, canvas.clientHeight - MARGIN];
      const covers = getCovers().map(function (box) {
        return [box[0] - MARGIN, box[1] - MARGIN, box[2] + MARGIN, box[3] + MARGIN];
      });
      return clearAreas(size, covers);
    }

    function show() {
      const features = Array.from(extras.values(), function (extra) {
        const ref = extra.ref;
        return {
          type: "Feature",
          properties: { network: SIGNS.network, ref: ref, ref_length: ref.length },
          geometry: { type: "Point", coordinates: extra.lngLat },
        };
      });
      map.getSource(SIGNS.extraSource).setData({ type: "FeatureCollection", features: features });
    }

    function update() {
      const signLayer = map.getLayer(SIGNS.layer);
      if (!isOutdated || !signLayer || !map.getSource(SIGNS.extraSource)) return;
      isOutdated = false;
      const before = extras;
      extras = new Map();
      if (map.getZoom() >= signLayer.minzoom) addMissing(signLayer, getAreas(), before);
      const isSame =
        extras.size === before.size &&
        Array.from(extras.keys()).every(function (ref) {
          return extras.get(ref) === before.get(ref);
        });
      if (!isSame) show();
    }

    /** The pieces of each interstate without a sign, by highway number. */
    function findUnsigned(signLayer, areas) {
      const signed = new Set();
      areas.forEach(function (area) {
        const box = [area.slice(0, 2), area.slice(2)];
        map.queryRenderedFeatures(box, { layers: [SIGNS.layer] }).forEach(function (feature) {
          signed.add(String(feature.properties.ref));
        });
      });
      const roads = new Map();
      map
        .querySourceFeatures(SIGNS.source, {
          sourceLayer: signLayer.sourceLayer,
          filter: map.getFilter(SIGNS.layer),
        })
        .forEach(function (feature) {
          const ref = String(feature.properties.ref);
          if (signed.has(ref)) return;
          const shape = feature.geometry;
          const lines = shape.type === "LineString" ? [shape.coordinates] : shape.coordinates;
          roads.set(ref, (roads.get(ref) || []).concat(lines));
        });
      return roads;
    }

    function addMissing(signLayer, areas, before) {
      const roads = findUnsigned(signLayer, areas);
      if (!roads.size) return;

      const labels = map
        .getStyle()
        .layers.filter(function (layer) {
          return layer.type === "symbol" && layer.id !== SIGNS.extraLayer;
        })
        .map(function (layer) {
          return layer.id;
        });
      function isLabelAt(point) {
        const box = [
          [point[0] - MARGIN, point[1] - MARGIN],
          [point[0] + MARGIN, point[1] + MARGIN],
        ];
        return map.queryRenderedFeatures(box, { layers: labels }).length > 0;
      }

      const taken = [];
      function toPoint(lngLat) {
        const point = map.project(lngLat);
        return [point.x, point.y];
      }
      function isFree(point) {
        const isTaken = taken.some(function (other) {
          return Math.hypot(point[0] - other[0], point[1] - other[1]) < 2.5 * MARGIN;
        });
        return !isTaken && !isLabelAt(point);
      }
      roads.forEach(function (lines, ref) {
        /* Stay in place if still on the map */
        const last = before.get(ref);
        const lastPoint = last && toPoint(last.lngLat);
        const canStay =
          last &&
          isFree(lastPoint) &&
          areas.some(function (area) {
            return isInside(lastPoint, area);
          });
        if (canStay) {
          extras.set(ref, last);
          taken.push(lastPoint);
          return;
        }
        const shapes = lines.map(function (line) {
          return line.map(toPoint);
        });
        const point = choosePoint(shapes, areas, isFree);
        if (!point) return;
        extras.set(ref, { ref: ref, lngLat: map.unproject(point).toArray() });
        taken.push(point);
      });
    }

    function setOutdated() {
      isOutdated = true;
    }
    map.on("move", setOutdated);
    map.on("resize", setOutdated);
    map.on("sourcedata", function (e) {
      if (e.tile && e.sourceId === SIGNS.source) setOutdated();
    });
    /* A new style has none of them */
    map.on("style.load", function () {
      extras = new Map();
      setOutdated();
    });
    map.on("idle", update);

    return function () {
      setOutdated();
      map.triggerRepaint();
    };
  }

  global.BetterWeatherRadarSigns = {
    clearAreas: clearAreas,
    choosePoint: choosePoint,
    follow: follow,
  };
})(typeof window !== "undefined" ? window : this);

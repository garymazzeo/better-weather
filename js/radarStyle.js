/**
 * The map under the radar, and the lines, highway signs and names over it. Everything
 * specific to OpenFreeMap is here, in case it has to be replaced. No page access.
 */
(function (global) {
  "use strict";

  const STYLES = "https://tiles.openfreemap.org/styles/";
  /** Where the base map's styles have their roads, borders and names */
  const SOURCE = "openmaptiles";
  /** The layer that radar images go right under */
  const RADAR_BEFORE = "over-shore";

  /** The signs of interstates, which js/radarSigns.js adds to */
  const SIGNS = {
    source: SOURCE,
    network: "us-interstate",
    layer: "sign-interstate",
    extraLayer: "sign-interstate-extra",
    extraSource: "extra-signs",
  };

  /* For the map only, as the page's own colors are in css/styles.css */
  const LIGHT = { background: "#f2f3f0", ink: "#27323e", halo: "#ffffff" };
  /** OpenFreeMap's own black doesn't match the page, and its names can't be read over radar */
  const DARK = { background: "#1f2b38", water: "#0c1219", ink: "#f4f8fc", halo: "#0c1219" };

  function styleUrl(isDark) {
    return STYLES + (isDark ? "dark" : "positron");
  }

  function isOneOf(property, values) {
    return ["match", ["get", property], values, true, false];
  }

  function line(id, sourceLayer, filter, paint, minzoom) {
    return {
      id: id,
      type: "line",
      source: SOURCE,
      "source-layer": sourceLayer,
      minzoom: minzoom || 0,
      filter: filter,
      layout: { "line-join": "round" },
      paint: paint,
    };
  }

  /**
   * A road with an outline.
   * @param {string} roadClass
   * @param {number} minzoom
   * @param {number[]} widths - zoom, width, zoom, width and so on
   * @param {number} opacity
   */
  function road(colors, roadClass, minzoom, widths, opacity) {
    function layer(id, color, extraWidth, layerOpacity) {
      const stops = widths.map(function (n, i) {
        return i % 2 ? n + extraWidth : n;
      });
      const paint = {
        "line-color": color,
        "line-opacity": layerOpacity,
        "line-width": ["interpolate", ["linear"], ["zoom"]].concat(stops),
      };
      return line(id, "transportation", isOneOf("class", [roadClass]), paint, minzoom);
    }
    const id = "over-" + roadClass;
    return [
      layer(id + "-halo", colors.halo, 1.6, opacity * 0.75),
      layer(id, colors.ink, 0, opacity),
    ];
  }

  function overlayLines(colors) {
    const ink = colors.ink;
    const shore = { "line-color": ink, "line-opacity": 0.45, "line-width": 0.7 };
    const county = {
      "line-color": ink,
      "line-opacity": 0.6,
      "line-width": 1,
      "line-dasharray": [4, 3],
    };
    const state = {
      "line-color": ink,
      "line-opacity": 0.75,
      "line-width": 1.4,
      "line-dasharray": [6, 2, 1.5, 2],
    };
    const isOnLand = ["!=", ["get", "maritime"], 1];
    return [
      line(RADAR_BEFORE, "water", ["!=", ["get", "class"], "swimming_pool"], shore),
      line("over-county", "boundary", ["==", ["get", "admin_level"], 6], county),
      line("over-state", "boundary", ["all", ["==", ["get", "admin_level"], 4], isOnLand], state),
    ].concat(
      road(colors, "secondary", 9, [9, 0.4, 12, 1], 0.6),
      road(colors, "primary", 8, [8, 0.4, 11, 1.2], 0.75),
      road(colors, "trunk", 5, [5, 0.4, 8, 1, 11, 1.8], 0.85),
      road(colors, "motorway", 4, [4, 0.6, 7, 1.4, 11, 2.6], 0.95)
    );
  }

  /** Signs along the roads. The base map's own only show closer in, or not at all. */
  function sign(id, networks, minzoom, spacing) {
    return {
      id: id,
      type: "symbol",
      source: SOURCE,
      "source-layer": "transportation_name",
      minzoom: minzoom,
      filter: ["all", isOneOf("network", networks), ["<=", ["coalesce", ["get", "ref_length"], 99], 3]],
      layout: {
        "icon-image": ["concat", ["get", "network"], "_", ["get", "ref_length"]],
        "icon-size": 1.15,
        "icon-rotation-alignment": "viewport",
        "icon-padding": 12,
        "text-rotation-alignment": "viewport",
        "text-field": ["to-string", ["get", "ref"]],
        "text-font": ["Noto Sans Regular"],
        "text-size": 11,
        "symbol-placement": "line",
        "symbol-spacing": spacing,
      },
    };
  }

  /** Signs that js/radarSigns.js adds where an interstate has none. Always drawn. */
  function extraSigns(like) {
    const layer = Object.assign({}, like, {
      id: SIGNS.extraLayer,
      source: SIGNS.extraSource,
    });
    delete layer["source-layer"];
    delete layer.filter;
    layer.layout = Object.assign({}, like.layout, {
      "symbol-placement": "point",
      "icon-allow-overlap": true,
      "text-allow-overlap": true,
      /* Doesn't push away other signs, which would then need extra ones too */
      "icon-ignore-placement": true,
      "text-ignore-placement": true,
    });
    return layer;
  }

  function isName(layer) {
    return layer.type === "symbol" && /^(place|water_name)$/.test(layer["source-layer"]);
  }

  /** Replaced by the lines and signs over the radar */
  function isReplaced(layer) {
    return (
      /^(boundary_3|boundary_state)$/.test(layer.id) ||
      (layer.type === "symbol" && layer["source-layer"] === "transportation_name")
    );
  }

  function recolorForDark(layer) {
    const paint = Object.assign({}, layer.paint);
    if (layer.id === "background") paint["background-color"] = DARK.background;
    if (layer.id === "water") paint["fill-color"] = DARK.water;
    if (layer.type === "symbol") {
      paint["text-color"] = DARK.ink;
      paint["text-halo-color"] = DARK.halo;
      paint["text-halo-width"] = 1.6;
      paint["text-halo-blur"] = 0;
    }
    return Object.assign({}, layer, { paint: paint });
  }

  /**
   * The whole map except for the radar images, which go under the RADAR_BEFORE layer.
   * @param {object|null} base - the style at styleUrl, or null if it couldn't be loaded
   * @param {boolean} isDark
   */
  function buildStyle(base, isDark) {
    const colors = isDark ? DARK : LIGHT;
    if (!base) {
      const paint = { "background-color": colors.background };
      return {
        version: 8,
        sources: {},
        layers: [{ id: "background", type: "background", paint: paint }],
      };
    }
    const kept = base.layers
      .filter(function (layer) {
        return !isReplaced(layer);
      })
      .map(function (layer) {
        return isDark ? recolorForDark(layer) : layer;
      });
    const interstates = sign(SIGNS.layer, [SIGNS.network], 6, 300);
    return Object.assign({}, base, {
      sources: Object.assign({}, base.sources, {
        [SIGNS.extraSource]: { type: "geojson", data: { type: "FeatureCollection", features: [] } },
      }),
      /* Each layer is drawn over those before it, and its signs and names win over theirs */
      layers: kept
        .filter(function (layer) {
          return !isName(layer);
        })
        .concat(
          overlayLines(colors),
          sign("sign-other", ["us-highway", "us-state"], 8, 350),
          interstates,
          extraSigns(interstates),
          kept.filter(isName)
        ),
    });
  }

  global.BetterWeatherRadarStyle = {
    RADAR_BEFORE: RADAR_BEFORE,
    SIGNS: SIGNS,
    styleUrl: styleUrl,
    buildStyle: buildStyle,
  };
})(typeof window !== "undefined" ? window : this);

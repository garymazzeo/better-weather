"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { styleUrl, buildStyle, RADAR_BEFORE } = require("../js/radarStyle.js").BetterWeatherRadarStyle;

const symbol = (id, sourceLayer) => ({ id, type: "symbol", "source-layer": sourceLayer, layout: {}, paint: {} });
/** A small base map, with its layers in the order that OpenFreeMap's have */
const base = () => ({
  version: 8,
  sources: { openmaptiles: { type: "vector" } },
  layers: [
    { id: "background", type: "background", paint: { "background-color": "#000000" } },
    { id: "water", type: "fill", "source-layer": "water", paint: { "fill-color": "#111111" } },
    symbol("water_name", "water_name"),
    { id: "road", type: "line", "source-layer": "transportation" },
    symbol("highway-shield-us-interstate", "transportation_name"),
    symbol("highway_name_motorway", "transportation_name"),
    { id: "boundary_state", type: "line", "source-layer": "boundary" },
    symbol("place_town", "place"),
    symbol("place_city", "place"),
  ],
});

for (const isDark of [false, true]) {
  const name = isDark ? "dark" : "light";
  const style = buildStyle(base(), isDark);
  const ids = style.layers.map((layer) => layer.id);
  const radar = ids.indexOf(RADAR_BEFORE);
  const at = (id) => {
    assert.ok(ids.includes(id), `no ${id}`);
    return ids.indexOf(id);
  };

  test(`${name}: the base map is under the radar, and lines and names over it`, () => {
    assert.ok(at("road") < radar);
    const lines = ["shore", "county", "state", "secondary", "primary", "trunk", "motorway"];
    for (const line of lines) assert.ok(at("over-" + line) >= radar, line);
    assert.ok(at("place_town") > at("sign-interstate"));
    assert.ok(at("sign-interstate") > at("over-motorway"));
    assert.deepEqual(ids.slice(-2), ["place_town", "place_city"]);
  });

  test(`${name}: town names win over signs, and interstates over other signs`, () => {
    /* MapLibre places the last layer first */
    assert.ok(at("sign-other") < at("sign-interstate"));
    assert.ok(at("sign-interstate") < at("sign-interstate-extra"));
    assert.ok(at("sign-interstate-extra") < at("place_town"));
    /* The base map's own signs and plain road numbers would repeat them */
    assert.ok(!ids.some((id) => id.startsWith("highway")));
  });
}

test("the light and dark maps differ, and only the dark one's names are recolored", () => {
  assert.notEqual(styleUrl(false), styleUrl(true));
  const town = (isDark) => buildStyle(base(), isDark).layers.find((layer) => layer.id === "place_town");
  assert.deepEqual(town(false).paint, {});
  assert.equal(town(true).paint["text-color"], "#f4f8fc");
});

test("the style that was loaded isn't changed, so it can be used again", () => {
  const loaded = base();
  buildStyle(loaded, true);
  assert.deepEqual(loaded, base());
});

test("without a base map there is a plain background for the radar", () => {
  const style = buildStyle(null, true);
  assert.deepEqual(style.sources, {});
  assert.deepEqual(style.layers.map((layer) => layer.type), ["background"]);
});

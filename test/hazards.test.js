"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const window = {};
const context = vm.createContext({ window });
for (const file of ["gridSeries.js", "chartLabels.js"]) {
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "js", file), "utf8"), context);
}
const { buildHourlyTimeline, hazardRows, precipitationTypes } = window.BetterWeatherGrid;
const { formatHazard, formatHazardCoverage, formatHazardBlock } = window.BetterWeatherLabels;

/** Weather for the timeline, from rows of [first hour, duration, ...[weather, coverage]]. */
function weatherOf(...rows) {
  const values = rows.map(([hour, duration, ...entries]) => ({
    validTime: `2020-01-01T${hour}:00:00+00:00/${duration}`,
    value: entries.map(([weather, coverage]) => ({ weather, coverage })),
  }));
  return buildHourlyTimeline({ properties: { weather: { values } } }).weather;
}

/** The hazard lines, as {type: [[first hour, hour after the last, coverage], ...]}. */
function linesOf(...rows) {
  return Object.fromEntries(
    Array.from(hazardRows(weatherOf(...rows)), (row) => [
      row.type,
      Array.from(row.blocks, (b) => [b.from, b.to, b.coverage]),
    ])
  );
}

const HAZARDS = {
  blowing_snow: "Blowing snow",
  blowing_dust: "Blowing dust",
  blowing_sand: "Blowing sand",
  fog: "Fog",
  freezing_fog: "Freezing fog",
  ice_fog: "Ice fog",
  freezing_spray: "Freezing spray",
  haze: "Haze",
  smoke: "Smoke",
  volcanic_ash: "Volcanic ash",
  hail: "Hail",
};

test("every hazard has a line of its own, named in text, and no likelihood", () => {
  for (const [type, name] of Object.entries(HAZARDS)) {
    assert.deepEqual(linesOf(["00", "PT2H", [type, "patchy"]]), { [type]: [[0, 2, "patchy"]] });
    assert.equal(formatHazard(type), name);
    assert.equal(precipitationTypes(weatherOf(["00", "PT2H", [type, "patchy"]])).length, 0, type);
  }
});

/* The rest of the weather names in https://api.weather.gov/openapi.json */
test("other weather types aren't hazards", () => {
  const others = [
    "drizzle", "freezing_drizzle", "freezing_rain", "frost", "ice_crystals", "rain",
    "rain_showers", "sleet", "snow", "snow_showers", "thunderstorms", "water_spouts",
    null, "something_new",
  ];
  for (const type of others) {
    assert.deepEqual(linesOf(["00", "PT2H", [type, "likely"]]), {}, String(type));
  }
  assert.deepEqual(linesOf(["00", "PT2H"]), {});
  assert.equal(hazardRows([]).length, 0);
});

test("an hour with several hazards has each of them, in the same order every time", () => {
  const expected = { blowing_snow: [[0, 3, "patchy"]], fog: [[1, 3, "areas"]] };
  const lines = linesOf(
    ["00", "PT1H", ["blowing_snow", "patchy"]],
    ["01", "PT2H", ["fog", "areas"], ["snow", "likely"], ["blowing_snow", "patchy"]]
  );
  assert.deepEqual(lines, expected);
  assert.deepEqual(Object.keys(lines), ["blowing_snow", "fog"]);
});

test("blowing snow continues after the snowfall ends", () => {
  /* Like Grand Rapids on December 25, 2026 */
  const weather = weatherOf(
    ["00", "PT1H", ["snow_showers", "chance"], ["blowing_snow", "patchy"]],
    ["01", "PT3H", ["blowing_snow", "patchy"]]
  );
  assert.deepEqual(Array.from(weather, (hour) => hour.snow), [2, 0, 0, 0]);
  const [row] = hazardRows(weather);
  assert.deepEqual([row.blocks.length, row.blocks[0].from, row.blocks[0].to], [1, 0, 4]);
});

test("a gap or a change of coverage starts a new block", () => {
  assert.deepEqual(
    linesOf(
      ["00", "PT1H", ["fog", "patchy"]],
      ["01", "PT1H", ["fog", "areas"]],
      ["02", "PT1H"],
      ["03", "PT2H", ["fog", "areas"]]
    ),
    { fog: [[0, 1, "patchy"], [1, 2, "areas"], [3, 5, "areas"]] }
  );
});

test("a hazard listed twice in an hour keeps the coverage with the higher level", () => {
  const coverage = (...names) =>
    linesOf(["00", "PT1H", ...names.map((name) => ["fog", name])]).fog[0][2];
  assert.equal(coverage("patchy", "widespread"), "widespread");
  assert.equal(coverage("widespread", "patchy"), "widespread");
  assert.equal(coverage(null, "patchy"), "patchy");
  assert.equal(coverage("patchy", null), "patchy");
  /* Equal levels: the first one listed */
  assert.equal(coverage("areas", "scattered"), "areas");
});

/* Every coverage name in https://api.weather.gov/openapi.json */
test("coverage uses NWS's own terms, with no likelihood added", () => {
  const terms = {
    areas: "Areas", brief: "Brief", chance: "Chance", definite: "Definite", few: "Few",
    frequent: "Frequent", intermittent: "Intermittent", isolated: "Isolated", likely: "Likely",
    numerous: "Numerous", occasional: "Occasional", patchy: "Patchy", periods: "Periods",
    scattered: "Scattered", slight_chance: "Slight chance", widespread: "Widespread",
  };
  for (const [name, text] of Object.entries(terms)) {
    const { blowing_snow: blocks } = linesOf(["00", "PT1H", ["blowing_snow", name]]);
    assert.deepEqual(blocks, [[0, 1, name]]);
    assert.equal(formatHazardCoverage({ coverage: name }), text);
  }
  assert.equal(formatHazardCoverage(null), "None");
});

test("a missing or unknown coverage shows only the hazard's name", () => {
  for (const coverage of [null, undefined, "something_new"]) {
    assert.deepEqual(linesOf(["00", "PT1H", ["ice_fog", coverage]]), { ice_fog: [[0, 1, null]] });
  }
  assert.equal(formatHazardCoverage({ coverage: null }), "");
  assert.equal(formatHazardBlock("ice_fog", { coverage: null }, () => true), "Ice fog");
});

test("a box has its coverage only if there is room", () => {
  assert.equal(formatHazardBlock("fog", { coverage: "slight_chance" }, () => true), "Slight chance");
  assert.equal(formatHazardBlock("fog", { coverage: "slight_chance" }, () => false), "");
});

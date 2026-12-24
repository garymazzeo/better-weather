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
const { buildHourlyTimeline, precipitationTotals } = window.BetterWeatherGrid;
const { formatTotal, formatBlockLabel } = window.BetterWeatherLabels;

const MM = "wmoUnit:mm";
const layer = (rows, uom = MM) => ({
  uom,
  values: rows.map(([start, duration, value]) => ({
    validTime: `2020-01-0${start}:00:00+00:00/${duration}`,
    value,
  })),
});
const weather = (...names) => ({
  values: [
    {
      validTime: "2020-01-01T00:00:00+00:00/P1D",
      value: names.map((name) => ({ weather: name, coverage: "likely" })),
    },
  ],
});
const totalsOf = (properties) => precipitationTotals(buildHourlyTimeline({ properties }));
/** Blocks as [first hour, hour after the last, inches]. */
const drawn = (blocks) => Array.from(blocks, (b) => [b.from, b.to, Number(b.inches.toFixed(3))]);
/** Newer ICU versions put a narrow no-break space before AM and PM. */
const plain = (text) => text.replace(/\u202f/g, " ");

/** Run with the clock partway through an hour of 1 January, which starts the timeline there. */
function atHour(hour, run) {
  const { Date: ContextDate } = vm.runInContext("({ Date })", context);
  const realNow = ContextDate.now;
  ContextDate.now = () => Date.UTC(2020, 0, 1, hour, 20);
  try {
    run();
  } finally {
    ContextDate.now = realNow;
  }
}

const SIX_HOURS = layer([["1T00", "PT6H", 2.54]]);

test("six-hour, three-hour and shortened first blocks each appear once, in inches", () => {
  const cases = [
    [[["1T00", "PT6H", 25.4], ["1T06", "PT6H", 12.7]], [[0, 6, 1], [6, 12, 0.5]]],
    [[["1T00", "PT3H", 25.4], ["1T03", "PT3H", 12.7]], [[0, 3, 1], [3, 6, 0.5]]],
    [[["1T00", "PT2H", 25.4], ["1T02", "PT6H", 12.7]], [[0, 2, 1], [2, 8, 0.5]]],
  ];
  for (const [rows, expected] of cases) {
    const totals = totalsOf({ weather: weather("rain"), quantitativePrecipitation: layer(rows) });
    assert.deepEqual(drawn(totals.rain), expected);
  }
});

test("a timeline that starts mid-block draws the rest, but keeps the total and start time", () => {
  atHour(4, () => {
    const totals = totalsOf({
      weather: weather("snow"),
      snowfallAmount: layer([["1T00", "PT3H", 254], ["1T03", "PT6H", 25.4], ["1T09", "PT6H", 50.8]]),
    });
    /* The block that is already over is gone */
    assert.deepEqual(drawn(totals.snow), [[0, 5, 1], [5, 11, 2]]);
    assert.equal(plain(formatTotal("snow", totals.snow[0], "UTC")), "1.0 in of snow, 3 AM–9 AM");
  });
});

test("a total isn't called rain if other types fell earlier in its block", () => {
  const hours = (start, duration, name) => ({
    validTime: `2020-01-01T${start}:00:00+00:00/${duration}`,
    value: [{ weather: name, coverage: "likely" }],
  });
  const forecast = {
    weather: { values: [hours("00", "PT3H", "snow"), hours("03", "PT9H", "rain")] },
    quantitativePrecipitation: layer([["1T00", "PT6H", 7.1], ["1T06", "PT6H", 2.54]]),
    snowfallAmount: layer([["1T00", "PT6H", 50.8]]),
  };
  /* The snow is over, but the total still includes it */
  atHour(4, () => assert.deepEqual(Object.keys(totalsOf(forecast)), ["liquid"]));
  /* The block with snow is over too */
  atHour(7, () => assert.deepEqual(Object.keys(totalsOf(forecast)), ["rain"]));
});

test("zero and missing amounts aren't totals, and a row with no totals is left out", () => {
  const rows = [["1T00", "PT6H", 0], ["1T06", "PT6H", null], ["1T12", "PT6H", 25.4]];
  const mixed = totalsOf({ weather: weather("rain"), quantitativePrecipitation: layer(rows) });
  assert.deepEqual(drawn(mixed.rain).filter((b) => b[2] > 0), [[12, 18, 1]]);
  /* Zero is known, so the legend can tell it from missing */
  assert.deepEqual(drawn(mixed.rain), [[0, 6, 0], [12, 18, 1]]);

  const nothing = layer(rows.slice(0, 2));
  for (const type of ["rain", "snow", "freezing_rain", "sleet", null]) {
    assert.deepEqual(
      Object.keys(totalsOf({
        weather: weather(type),
        quantitativePrecipitation: nothing,
        snowfallAmount: nothing,
        iceAccumulation: nothing,
      })),
      []
    );
    assert.deepEqual(Object.keys(totalsOf({ weather: weather(type) })), []);
  }
});

test("the liquid total goes under rain only when no other type is forecast", () => {
  const all = {
    quantitativePrecipitation: SIX_HOURS,
    snowfallAmount: SIX_HOURS,
    iceAccumulation: SIX_HOURS,
  };
  const cases = [
    [["rain"], ["rain"]],
    [["rain", "thunderstorms"], ["rain"]],
    [["snow"], ["snow", "liquid"]],
    [["rain", "snow"], ["snow", "liquid"]],
    [["freezing_rain"], ["freezingRain", "liquid"]],
    [["sleet"], ["liquid"]],
    [["rain", "sleet"], ["liquid"]],
    [["rain", "snow", "freezing_rain", "sleet"], ["snow", "freezingRain", "liquid"]],
    /* An amount without a type */
    [[null], ["liquid"]],
    [["thunderstorms"], ["liquid"]],
  ];
  for (const [names, rows] of cases) {
    const totals = totalsOf({ ...all, weather: weather(...names) });
    assert.deepEqual(Object.keys(totals), rows, String(names));
  }
  assert.deepEqual(Object.keys(totalsOf(all)), ["liquid"], "no weather data");
});

test("each row's totals come from its own NWS amount", () => {
  const totals = totalsOf({
    weather: weather("snow", "freezing_rain"),
    quantitativePrecipitation: layer([["1T00", "PT6H", 25.4]]),
    snowfallAmount: layer([["1T00", "PT6H", 254]]),
    iceAccumulation: layer([["1T00", "PT6H", 5.08]]),
  });
  assert.deepEqual(drawn(totals.liquid), [[0, 6, 1]]);
  assert.deepEqual(drawn(totals.snow), [[0, 6, 10]]);
  assert.deepEqual(drawn(totals.freezingRain), [[0, 6, 0.2]]);
});

test("amounts are converted by their unit, and left out if it isn't known", () => {
  const inches = (value, uom) => {
    const totals = totalsOf({
      weather: weather("rain"),
      quantitativePrecipitation: { ...layer([["1T00", "PT6H", value]]), uom },
    });
    return totals.rain && drawn(totals.rain)[0][2];
  };
  assert.equal(inches(25.4, "wmoUnit:mm"), 1);
  assert.equal(inches(0.0254, "wmoUnit:m"), 1);
  assert.equal(inches(1, "wmoUnit:something_new"), undefined);
  assert.equal(inches(1, undefined), undefined);
});

const block = (inches) => ({
  startMs: Date.UTC(2020, 0, 1, 18),
  endMs: Date.UTC(2020, 0, 2, 0),
  inches,
});

test("a total names what is measured, with times where the forecast is", () => {
  const cases = [
    ["snow", 0.2, "America/Los_Angeles", "0.2 in of snow, 10 AM–4 PM"],
    ["freezingRain", 0.15, "America/Chicago", "0.15 in of ice, 12 PM–6 PM"],
    ["rain", 0.42, "America/Chicago", "0.42 in of rain, 12 PM–6 PM"],
    ["liquid", 0.15, "America/New_York", "0.15 in, 1 PM–7 PM"],
  ];
  for (const [row, inches, timeZone, text] of cases) {
    assert.equal(plain(formatTotal(row, block(inches), timeZone)), text);
  }
});

test("small totals are rounded, but never to zero", () => {
  const label = (row, inches) => formatBlockLabel(row, inches, () => true);
  /* The smallest steps NWS uses, which divide to just under 0.01 and 0.1 */
  assert.equal(label("liquid", 0.254 / 25.4), "0.01 in");
  assert.equal(label("snow", 2.54 / 25.4), "0.1 in");
  assert.equal(label("liquid", 0.004), "<0.01 in");
  assert.equal(label("snow", 0.04), "<0.1 in");
});

test("a box too narrow for its total drops the unit, then the number", () => {
  const label = (room) => formatBlockLabel("liquid", 0.15, (text) => text.length <= room);
  assert.equal(label(7), "0.15 in");
  assert.equal(label(4), "0.15");
  assert.equal(label(3), "");
});

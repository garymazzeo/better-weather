"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const window = {};
const context = vm.createContext({ window, Intl, Date });
for (const file of ["vendor/suncalc.js", "chartLabels.js", "chartPlugins.js"]) {
  const source = fs.readFileSync(path.join(__dirname, "..", "js", file), "utf8");
  vm.runInContext(source, context);
}
context.SunCalc = window.SunCalc;
const { formatValue, formatLabel, placeLabels } = window.BetterWeatherLabels;
const { nightBands } = window.BetterWeatherChartPlugins;

test("legend values carry their unit, and zero is not missing", () => {
  const cases = [
    ["temperature", 46.6, "47°"],
    ["temperature", 0, "0°"],
    ["temperature", -0.4, "0°"],
    ["speed", 22.7, "23 mph"],
    ["speed", 0, "0 mph"],
    ["percent", 0, "0%"],
    ["amount", 0.114, "0.11 in"],
    ["amount", 0.004, "<0.01 in"],
    ["amount", 0, "0 in"],
    ["coverage", 0, "None"],
    ["coverage", 1, "Slight chance"],
    ["coverage", 2, "Chance"],
    ["coverage", 3, "Likely"],
    ["coverage", 4, "Definite"],
  ];
  for (const [format, value, text] of cases) assert.equal(formatValue(format, value), text);
  for (const missing of [null, undefined, NaN]) {
    assert.equal(formatValue("temperature", missing), "–");
  }
});

test("line labels skip empty values but keep zero degrees", () => {
  assert.equal(formatLabel("temperature", 0), "0°");
  assert.equal(formatLabel("speed", 22.7), "23");
  for (const format of ["speed", "percent", "amount", "coverage"]) {
    assert.equal(formatLabel(format, 0), "");
  }
  assert.equal(formatLabel("temperature", null), "");
});

test("likelihoods have no labels on the bars, since the axis names them", () => {
  for (const level of [0, 1, 2, 3, 4]) assert.equal(formatLabel("coverage", level), "");
});

const area = { left: 0, right: 200, top: 0, bottom: 100 };
const label = (x, y, width = 20) => ({ x, y, width });

test("the top line's label goes above and the bottom line's below", () => {
  const [top, bottom] = placeLabels([[label(50, 60), label(50, 40)]], area);
  assert.ok(top.y === 40 && top.baseline < 40);
  assert.ok(bottom.y === 60 && bottom.baseline > 60);
});

test("a label that would leave the plot moves to the other side, or is skipped", () => {
  const [flipped] = placeLabels([[label(50, 4)]], area);
  assert.ok(flipped.baseline > 4);
  assert.equal(placeLabels([[label(50, 50)]], { ...area, top: 45, bottom: 55 }).length, 0);
});

test("a bar's label is never placed inside the bar", () => {
  const bar = { ...label(50, 60), onBar: true };
  const placed = placeLabels([[bar, label(50, 40)]], area);
  assert.ok(placed.find((l) => l.onBar).baseline < 60);
  assert.equal(placeLabels([[{ ...bar, y: 4 }]], area).length, 0);
});

test("labels at the ends of the timeline shift sideways to stay visible", () => {
  const [first, last] = placeLabels([[label(8, 50, 24)], [label(195, 50, 24)]], area);
  assert.equal(first.x, 12);
  assert.equal(last.x, 188);
});

test("labels never overlap, whatever the values", () => {
  let seed = 1;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let run = 0; run < 200; run++) {
    const columns = [40, 60, 80, 100].map((x) =>
      [0, 1, 2].map(() => label(x, random() * 100, 18 + random() * 20))
    );
    const placed = placeLabels(columns, area);
    assert.ok(placed.length > 0);
    placed.forEach((a, i) =>
      placed.slice(i + 1).forEach((b) => {
        const apart =
          Math.abs(a.x - b.x) >= (a.width + b.width) / 2 ||
          Math.abs(a.baseline - b.baseline) >= 12;
        assert.ok(apart, JSON.stringify([a, b]));
      })
    );
  }
});

test("night bands cover sunset to sunrise as single spans", () => {
  // Chicago, noon CST on 23 Dec 2026: sunset is about 4:23 PM, sunrise 7:16 AM.
  const start = Date.UTC(2026, 11, 23, 18);
  const hours = Array.from({ length: 48 }, (_, i) => start + i * 3600000);
  const bands = nightBands(hours, 41.88, -87.63);
  assert.equal(bands.length, 2);
  // Each hour is a cell centred on its time, so noon sits at 0.5.
  assert.ok(Math.abs(bands[0].start - 4.9) < 0.2, bands[0].start);
  assert.ok(Math.abs(bands[0].end - 19.8) < 0.2, bands[0].end);
});

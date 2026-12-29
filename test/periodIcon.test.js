"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const window = {};
const source = fs.readFileSync(path.join(__dirname, "..", "js", "periodIcon.js"), "utf8");
vm.runInNewContext(source, { window });

function icon(shortForecast, period) {
  return window.BetterWeatherPeriodIcon.classify({
    name: "Today",
    isDaytime: true,
    temperature: 61,
    temperatureUnit: "F",
    shortForecast,
    detailedForecast: `${shortForecast}, with a high near 61. West wind 5 to 10 mph.`,
    ...period,
  });
}

test("the icon matches the short forecast on the card", () => {
  const cases = [
    ["Sunny", "clear"],
    ["Mostly Sunny", "clear"],
    ["Partly Sunny", "partly"],
    ["Partly Cloudy", "partly"],
    ["Increasing Clouds", "partly"],
    ["Mostly Cloudy", "cloudy"],
    ["Cloudy", "cloudy"],
    ["Patchy Fog then Sunny", "fog"],
    ["Sunny and Breezy", "wind"],
    ["Windy", "wind"],
    ["Slight Chance Light Rain then Sunny", "rain"],
    ["Mostly Cloudy then Slight Chance Snow Showers", "snow"],
    ["Showers And Thunderstorms Likely", "thunder"],
    ["Freezing Rain", "mix"],
  ];
  for (const [text, expected] of cases) assert.equal(icon(text), expected, text);
});

test("clear and partly cloudy nights have no sun", () => {
  const night = { name: "Tonight", isDaytime: false };
  assert.equal(icon("Mostly Clear", night), "clearNight");
  assert.equal(icon("Partly Cloudy", night), "partlyNight");
  assert.equal(icon("Cloudy", night), "cloudy");
});

test("without a short forecast, the icon comes from the detailed one", () => {
  assert.equal(icon("", { detailedForecast: "Snow likely." }), "snow");
});

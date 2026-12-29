"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const window = {};
vm.createContext(window);
window.window = window;
for (const file of ["period.js", "periodCard.js"]) {
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "js", file), "utf8"), window);
}
const { describe, describeSource } = window.BetterWeatherPeriodCard;

const day = {
  name: "Today",
  isDaytime: true,
  temperature: 40,
  temperatureUnit: "F",
  shortForecast: "Mostly Sunny",
  detailedForecast: "Mostly sunny, with a high near 40. West wind 5 to 10 mph.",
};
const night = {
  name: "Tonight",
  isDaytime: false,
  temperature: 27,
  temperatureUnit: "F",
  shortForecast: "Mostly Clear",
  detailedForecast: "Mostly clear, with a low around 27.",
};
const without = (period, ...fields) => {
  const rest = { ...period };
  for (const field of fields) delete rest[field];
  return rest;
};

test("a card has the period's name, icon, temperature and forecast", () => {
  assert.deepEqual({ ...describe(day) }, {
    name: "Today",
    icon: "clear",
    isNight: false,
    temperature: "40°",
    forecast: "Mostly Sunny",
    record: "",
    isNearRecord: false,
  });
  assert.deepEqual({ ...describe(night) }, {
    name: "Tonight",
    icon: "clearNight",
    isNight: true,
    temperature: "27°",
    forecast: "Mostly Clear",
    record: "",
    isNearRecord: false,
  });
});

test("the temperature can be zero, negative or missing", () => {
  assert.equal(describe({ ...day, temperature: 0 }).temperature, "0°");
  assert.equal(describe({ ...day, temperature: -4 }).temperature, "-4°");
  assert.equal(describe({ ...day, temperature: null }).temperature, "—");
  assert.equal(describe(without(day, "temperature")).temperature, "—");
});

test("only a temperature that isn't in Fahrenheit names its unit", () => {
  assert.equal(describe(without(day, "temperatureUnit")).temperature, "40°");
  assert.equal(describe({ ...day, temperatureUnit: "C" }).temperature, "40°C");
});

test("without a short forecast, the text and icon come from the detailed one", () => {
  const card = describe({ ...day, shortForecast: "", detailedForecast: "Snow likely." });
  assert.equal(card.forecast, "Snow likely.");
  assert.equal(card.icon, "snow");
});

test("without a forecast, the text is empty and the icon comes from the temperature", () => {
  const blank = without(day, "shortForecast", "detailedForecast");
  assert.equal(describe(blank).forecast, "");
  assert.equal(describe(blank).icon, "default");
  assert.equal(describe({ ...blank, temperature: 20 }).icon, "cold");
  assert.equal(describe({ ...blank, temperature: 95 }).icon, "hot");
  assert.equal(describe({ ...blank, temperature: null }).icon, "default");
});

test("a period without a name is called Period", () => {
  assert.equal(describe(without(day, "name")).name, "Period");
});

test("without a day or night value, the icon, color and record all go by the name", () => {
  const record = { value: 30, year: "1983" };
  const card = (name, isDaytime) => {
    const { icon, isNight, record: text } = describe({ ...night, name, isDaytime }, record);
    return [icon, isNight, text];
  };
  const asNight = ["clearNight", true, "Below record low 30° (1983)"];
  const asDay = ["clear", false, "Near record high 30° (1983)"];
  assert.deepEqual(card("Tonight"), asNight);
  assert.deepEqual(card("Wednesday Night", null), asNight);
  assert.deepEqual(card("Wednesday"), asDay);
  assert.deepEqual(card(undefined), asDay);
  assert.deepEqual(card("Tonight", true), asDay, "the forecast's own value comes first");
  assert.deepEqual(card("Wednesday", false), asNight, "the forecast's own value comes first");
});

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
  for (const [shortForecast, expected] of cases) {
    assert.equal(describe({ ...day, shortForecast }).icon, expected, shortForecast);
  }
});

test("clear and partly cloudy nights have no sun", () => {
  const icon = (shortForecast) => describe({ ...night, shortForecast }).icon;
  assert.equal(icon("Mostly Clear"), "clearNight");
  assert.equal(icon("Partly Cloudy"), "partlyNight");
  assert.equal(icon("Cloudy"), "cloudy");
});

test("the record line says when the forecast is near, ties or passes the record", () => {
  const line = (period, temperature, record) => {
    const card = describe({ ...period, temperature }, record);
    return [card.record, card.isNearRecord];
  };
  const high = { value: 61, year: "2015" };
  assert.deepEqual(line(day, 40, high), ["Record high 61° (2015)", false]);
  assert.deepEqual(line(day, 57, high), ["Record high 61° (2015)", false]);
  assert.deepEqual(line(day, 58, high), ["Near record high 61° (2015)", true]);
  assert.deepEqual(line(day, 61, high), ["Ties record high 61° (2015)", true]);
  assert.deepEqual(line(day, 62, high), ["Above record high 61° (2015)", true]);
  const low = { value: -10, year: "1983" };
  assert.deepEqual(line(night, 27, low), ["Record low -10° (1983)", false]);
  assert.deepEqual(line(night, -6, low), ["Record low -10° (1983)", false]);
  assert.deepEqual(line(night, -7, low), ["Near record low -10° (1983)", true]);
  assert.deepEqual(line(night, -10, low), ["Ties record low -10° (1983)", true]);
  assert.deepEqual(line(night, -11, low), ["Below record low -10° (1983)", true]);
});

test("the record line is empty without a record, or a temperature in Fahrenheit", () => {
  const record = { value: 41, year: "2015" };
  for (const [period, found] of [
    [day, null],
    [{ ...day, temperature: null }, record],
    [{ ...day, temperatureUnit: "C" }, record],
  ]) {
    const card = describe(period, found);
    assert.equal(card.record, "");
    assert.equal(card.isNearRecord, false);
  }
});

test("the source line says where the records come from, how far away, and since when", () => {
  const station = { name: "CHELSEA", miles: 2.4, isOfficial: false, since: "1901" };
  assert.equal(describeSource(station), "Records from Chelsea, 2 miles away · since 1901");
  assert.equal(
    describeSource({ ...station, name: "UNIVERSITY OF MICHIGAN", miles: 0.2 }),
    "Records from University of Michigan, 1 mile away · since 1901"
  );
  assert.equal(
    describeSource({ name: "DTW Area", miles: 19.3, isOfficial: true, since: "1874" }),
    "Records from Dtw Area, 19 miles away (nearest official NWS climate site) · since 1874"
  );
});

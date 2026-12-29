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

const TYPES = ["rain", "snow", "freezingRain", "sleet", "thunder"];

/** The timeline's weather for each hour, from rows of [validTime, ...[weather, coverage]]. */
function hoursOf(...rows) {
  const values = rows.map(([validTime, ...entries]) => ({
    validTime,
    value: entries.map(([weather, coverage]) => ({ weather, coverage })),
  }));
  return window.BetterWeatherGrid.buildHourlyTimeline({ properties: { weather: { values } } })
    .weather;
}

const HOUR = "2020-01-01T00:00:00+00:00/PT1H";

/** Only the types that are forecast in one hour, such as {rain: 2}. */
function levels(...entries) {
  const [hour] = hoursOf([HOUR, ...entries]);
  return Object.fromEntries(TYPES.filter((type) => hour[type]).map((type) => [type, hour[type]]));
}

test("shows the type and likelihood that NWS forecasts", () => {
  assert.deepEqual(levels(["freezing_rain", "chance"]), { freezingRain: 2 });
  assert.deepEqual(levels(["snow_showers", "slight_chance"]), { snow: 1 });
  assert.deepEqual(levels(["snow", "slight_chance"]), { snow: 1 });
  assert.deepEqual(levels(["rain_showers", "chance"]), { rain: 2 });
  assert.deepEqual(levels(["thunderstorms", "isolated"]), { thunder: 1 });
});

/* Every weather name in https://api.weather.gov/openapi.json */
test("every NWS weather type is shown as the right type, or not as precipitation", () => {
  const shownAs = {
    rain: ["rain", "rain_showers", "drizzle"],
    snow: ["snow", "snow_showers"],
    freezingRain: ["freezing_rain", "freezing_drizzle"],
    sleet: ["sleet"],
    thunder: ["thunderstorms"],
  };
  for (const [type, names] of Object.entries(shownAs)) {
    for (const name of names) assert.deepEqual(levels([name, "likely"]), { [type]: 3 }, name);
  }
  const others = [
    "blowing_dust", "blowing_sand", "blowing_snow", "fog", "freezing_fog", "freezing_spray",
    "frost", "hail", "haze", "ice_crystals", "ice_fog", "smoke", "volcanic_ash", "water_spouts",
    null, "something_new",
  ];
  for (const name of others) assert.deepEqual(levels([name, "definite"]), {}, String(name));
});

/* Every coverage name in https://api.weather.gov/openapi.json */
test("every NWS coverage has its level, and a missing or unknown one is level 1", () => {
  const names = {
    1: ["slight_chance", "isolated", "few", "patchy", null, undefined, "something_new"],
    2: ["chance", "scattered", "areas"],
    3: ["likely", "numerous"],
    4: ["definite", "widespread", "occasional", "periods", "frequent", "intermittent", "brief"],
  };
  for (const [level, coverages] of Object.entries(names)) {
    for (const coverage of coverages) {
      assert.deepEqual(levels(["snow", coverage]), { snow: Number(level) }, String(coverage));
    }
  }
});

test("each type keeps its own likelihood, and the higher one if listed twice", () => {
  assert.deepEqual(
    levels(["rain", "chance"], ["snow", "likely"], ["sleet", "slight_chance"], ["thunderstorms", "few"]),
    { rain: 2, snow: 3, sleet: 1, thunder: 1 }
  );
  assert.deepEqual(levels(["rain", "slight_chance"], ["rain_showers", "likely"]), { rain: 3 });
  assert.deepEqual(levels(["rain_showers", "likely"], ["rain", "slight_chance"]), { rain: 3 });
});

/** The detail words in one hour, such as {rain: "scattered"}. */
function details(...entries) {
  return { ...hoursOf([HOUR, ...entries])[0].details };
}

test("a coverage that says more than how likely keeps its word", () => {
  const words = [
    "occasional", "periods", "frequent", "intermittent", "brief",
    "isolated", "few", "patchy", "scattered", "areas", "numerous", "widespread",
  ];
  for (const word of words) assert.deepEqual(details(["snow", word]), { snow: word });
  for (const plain of ["slight_chance", "chance", "likely", "definite", null, "something_new"]) {
    assert.deepEqual(details(["snow", plain]), {}, String(plain));
  }
  assert.deepEqual(details(["fog", "patchy"]), {});
  assert.deepEqual(details(["rain", "scattered"], ["snow", "chance"], ["sleet", "brief"]), {
    rain: "scattered",
    sleet: "brief",
  });
});

/* The NWS coverage names and wording listed in #22 */
test("the legend names the likelihood, and adds the detail word when there is one", () => {
  const legends = {
    slight_chance: "Slight chance",
    chance: "Chance",
    likely: "Likely",
    definite: "Definite",
    isolated: "Slight chance, isolated",
    few: "Slight chance, in a few places",
    patchy: "Slight chance, patchy",
    scattered: "Chance, scattered",
    areas: "Chance, in some areas",
    numerous: "Likely, in many places",
    widespread: "Definite, widespread",
    occasional: "Definite, occasional",
    periods: "Definite, in periods",
    frequent: "Definite, frequent",
    intermittent: "Definite, intermittent",
    brief: "Definite, brief",
  };
  const legend = (hour, type) =>
    window.BetterWeatherLabels.formatValue("coverage", hour[type], hour.details[type]);
  for (const [coverage, text] of Object.entries(legends)) {
    const [hour] = hoursOf([HOUR, ["snow", coverage]]);
    assert.equal(legend(hour, "snow"), text);
    assert.equal(legend(hour, "rain"), "None");
  }
});

test("only types forecast somewhere in the timeline have a row, in a fixed order", () => {
  const typesOf = (...rows) =>
    Array.from(window.BetterWeatherGrid.precipitationTypes(hoursOf(...rows)));
  const LATER = "2020-01-01T05:00:00+00:00/PT1H";
  assert.deepEqual(typesOf([HOUR, ["snow", "likely"]], [LATER, ["rain", "chance"]]), [
    "rain",
    "snow",
  ]);
  assert.deepEqual(
    typesOf([HOUR, ["sleet", "chance"], ["freezing_rain", "chance"], ["snow", "chance"], ["rain", null]]),
    ["rain", "snow", "freezingRain", "sleet"]
  );
  assert.deepEqual(typesOf([HOUR, [null, null]], [LATER, ["fog", "patchy"], ["thunderstorms", "chance"]]), []);
});

test("a forecast with no weather data isn't mistaken for a dry one", () => {
  const build = (properties) =>
    window.BetterWeatherGrid.buildHourlyTimeline({ properties }).hasWeather;
  const temperature = { values: [{ validTime: HOUR, value: 1 }] };
  assert.equal(build({ temperature }), false);
  assert.equal(build({ temperature, weather: { values: [] } }), false);
  const dry = { values: [{ validTime: HOUR, value: [{ weather: null, coverage: null }] }] };
  assert.equal(build({ temperature, weather: dry }), true);
});

test("a type listed twice keeps a word only if it describes all of the highest level", () => {
  const cases = [
    /* The word belongs to the highest level */
    [["rain", "occasional"], ["rain_showers", "chance"], { rain: "occasional" }],
    [["rain", "chance"], ["rain_showers", "occasional"], { rain: "occasional" }],
    /* The word belongs to a lower level */
    [["rain", "likely"], ["rain_showers", "scattered"], {}],
    [["rain", "scattered"], ["rain_showers", "likely"], {}],
    /* Another entry at the level has no word */
    [["rain", "definite"], ["rain_showers", "brief"], {}],
    [["rain", "brief"], ["rain_showers", "definite"], {}],
    /* Different words at the same level */
    [["rain", "periods"], ["rain_showers", "brief"], { rain: "periods" }],
    [["rain", "brief"], ["rain_showers", "periods"], { rain: "brief" }],
  ];
  for (const [first, second, expected] of cases) {
    assert.deepEqual(details(first, second), expected, `${first} then ${second}`);
  }
  /* A plain entry between two words still rules both out */
  assert.deepEqual(details(["rain", "brief"], ["drizzle", "definite"], ["rain", "periods"]), {});
});

test("each hour has its own levels and words, and overlapping rows follow the same rules", () => {
  const hours = hoursOf(
    ["2020-01-01T00:00:00+00:00/PT2H", ["snow", "scattered"]],
    ["2020-01-01T01:00:00+00:00/PT2H", ["snow", "chance"], ["sleet", "few"]]
  );
  assert.deepEqual(
    Array.from(hours, (hour) => [hour.snow, hour.sleet, { ...hour.details }]),
    [
      [2, 0, { snow: "scattered" }],
      [2, 1, { sleet: "few" }],
      [2, 1, { sleet: "few" }],
    ]
  );
});

test("thunder uses the NWS percentage when there is one, or else its likelihood", () => {
  const start = "2020-01-01T0";
  const timeline = window.BetterWeatherGrid.buildHourlyTimeline({
    properties: {
      weather: {
        values: [
          { validTime: start + "0:00:00+00:00/PT2H", value: [{ weather: "thunderstorms", coverage: "isolated" }] },
          { validTime: start + "2:00:00+00:00/PT1H", value: [{ weather: "thunderstorms", coverage: "definite" }] },
          { validTime: start + "3:00:00+00:00/PT2H", value: [] },
        ],
      },
      probabilityOfThunder: { values: [
        { validTime: start + "0:00:00+00:00/PT1H", value: 5 },
        { validTime: start + "4:00:00+00:00/PT1H", value: 0 },
      ] },
    },
  });
  const line = window.BetterWeatherGrid.thunderLine(timeline);
  assert.deepEqual(Array.from(line), [5, 22, 88, null, 0]);
});

/** What the hour slider says for one hour with these values. */
function spoken(values, ...entries) {
  const [weather] = entries.length ? hoursOf([HOUR, ...entries]) : hoursOf([HOUR]);
  const series = { temperatureF: null, windMph: null, pop: null, skyCover: null, ...values };
  const timeline = Object.fromEntries(Object.entries(series).map(([key, v]) => [key, [v]]));
  return window.BetterWeatherLabels.describeHour({ ...timeline, weather: [weather] }, 0);
}

test("the hour slider says the main weather for the hour", () => {
  assert.equal(
    spoken({ temperatureF: 28.4, pop: 62, windMph: 11.7, skyCover: 95 }, ["snow", "likely"]),
    "28°, snow likely, 62% chance of precipitation, wind 12 mph"
  );
  assert.equal(
    spoken({ temperatureF: 71, pop: 30 }, ["rain_showers", "chance"], ["thunderstorms", "slight_chance"]),
    "71°, chance of rain, slight chance of thunder, 30% chance of precipitation"
  );
  assert.equal(spoken({ temperatureF: 33 }, ["freezing_rain", "definite"]), "33°, freezing rain");
});

test("the hour slider says the sky cover when it is dry", () => {
  assert.equal(
    spoken({ temperatureF: 0, pop: 0, windMph: 0, skyCover: 3 }),
    "0°, clear, wind 0 mph"
  );
  assert.equal(spoken({ skyCover: 40 }), "partly cloudy");
  assert.equal(spoken({ skyCover: 100 }), "cloudy");
});

test("a clear sky is sunny by day", () => {
  const { describeHour, briefWeather } = window.BetterWeatherLabels;
  const [weather] = hoursOf([HOUR]);
  const at = (sky) => ({
    temperatureF: [43], windMph: [null], pop: [null], skyCover: [sky], weather: [weather],
  });
  assert.equal(describeHour(at(3), 0, true), "43°, sunny");
  assert.equal(briefWeather(at(3), 0, true), "43° Sunny");
  assert.equal(briefWeather(at(20), 0, true), "43° Mostly sunny");
  assert.equal(briefWeather(at(3), 0, false), "43° Clear");
  assert.equal(briefWeather(at(null), 0, true), "43°");
});

test("brief weather puts precipitation before the sky", () => {
  const [weather] = hoursOf([HOUR, ["snow", "likely"], ["thunderstorms", "chance"]]);
  const timeline = { temperatureF: [28], skyCover: [100], weather: [weather] };
  assert.equal(window.BetterWeatherLabels.briefWeather(timeline, 0, true), "28° Snow likely");
});

test("the hour slider says hazards such as fog, with the sky cover or precipitation", () => {
  assert.equal(
    spoken({ temperatureF: 32, skyCover: 100 }, ["freezing_fog", "areas"]),
    "32°, cloudy, freezing fog"
  );
  assert.equal(
    spoken({ skyCover: 100 }, ["snow", "likely"], ["blowing_snow", "patchy"]),
    "snow likely, blowing snow"
  );
  const [weather] = hoursOf([HOUR]);
  weather.hazards = { hail: "small_hail" };
  const timeline = { temperatureF: [70], windMph: [null], pop: [null], skyCover: [60] };
  assert.equal(
    window.BetterWeatherLabels.describeHour({ ...timeline, weather: [weather] }, 0),
    "70°, mostly cloudy, hail in any storms"
  );
});

test("the hour slider leaves out what isn't known", () => {
  assert.equal(spoken({}), "");
});

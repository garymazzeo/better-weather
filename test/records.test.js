"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const window = { console: { warn() {} } };
vm.createContext(window);
window.window = window;
for (const file of ["period.js", "records.js"]) {
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "js", file), "utf8"), window);
}
const { create, find, stationFacts } = window.BetterWeatherRecords;

/** Stands in for the location module. Notes each update, and can try again after a failure. */
function follow(records, request, place, periods) {
  const updates = [];
  const send = (url, options) => request(url.split("/").at(-1), JSON.parse(options.body));
  let run;
  const getMore = (part) => {
    assert.ok(part.retryOnReturn);
    run = () =>
      new Promise((resolve) => resolve(part.get(send))).then(part.show).catch((err) => {
        part.fail(err);
        throw err;
      });
  };
  records.follow(getMore, place, periods, (update) => updates.push(update));
  return { updates, finished: run(), retry: () => run() };
}

/** The records after everything has loaded, on a new visit. */
async function load(request, place, periods, storage = null) {
  const { updates, finished } = follow(create({ storage }), request, place, periods);
  await finished;
  return updates.at(-1).records;
}

/** The records shown before any request finishes, on a new visit. */
function loadSaved(place, periods, storage) {
  const unanswered = () => new Promise(() => {});
  return follow(create({ storage }), unanswered, place, periods).updates[0].records;
}

const place = { lat: 42.28, lon: -83.74, feet: 850 };
const day = { isDaytime: true, startTime: "2026-12-23T06:00:00-05:00", temperature: 58 };
const night = {
  isDaytime: false,
  startTime: "2026-12-23T18:00:00-05:00",
  endTime: "2026-12-24T06:00:00-05:00",
  temperature: 27,
};

const range = (start, end = "2026-12-22") => [[start, end], [start, end]];
const station = (name, lat, start, extra) => ({
  name,
  sids: [name + " 2"],
  ll: [-83.74, lat],
  elev: 850,
  valid_daterange: range(start),
  ...extra,
});
const site = (code) => ({ name: code + " Area", sids: [code + "thr 9"], valid_daterange: range("1874-01-01") });
const row = (value, date, years = "140") => [[value, date], years];
const complete = [
  [row("61", "2015-12-23"), row("61", "1889-12-24")],
  [row("-12", "1983-12-23"), row("-10", "1983-12-24")],
];

const NO_DATA = { error: "no data available" };
/** Averages of 34 and 20 for each date asked for. */
function everyDate({ sdate, edate }) {
  const data = [];
  for (let time = Date.parse(sdate); time <= Date.parse(edate); time += 86400000) {
    data.push([new Date(time).toISOString().slice(0, 10), "34", "20"]);
  }
  return { data };
}
const isForAverages = (params) => !!params.elems[0].normal;

/**
 * Fake ACIS. Looks up records by station id, and notes which were asked for. Every station
 * has averages, except those with a reply, or a function that makes one, in averages.
 */
function acis({ stations = [], sites = [], records = {}, averages = {} }) {
  const asked = [];
  const request = async (method, params) => {
    if (method === "StnMeta") return { meta: params.bbox ? stations : sites };
    if (isForAverages(params)) {
      const reply = averages[params.sid] || everyDate;
      return typeof reply === "function" ? reply(params) : reply;
    }
    asked.push(params);
    return records[params.sid] ? { smry: records[params.sid] } : { error: "no data" };
  };
  return { request, asked, names: () => asked.map((params) => params.sid) };
}

test("uses the nearest station that is close, long-running, current and at a similar height", async () => {
  const { request, names, asked } = acis({
    stations: [
      station("FARTHER", 42.38, "1881-01-01"),
      station("NEW", 42.281, "2003-01-01"),
      station("CLOSED", 42.282, "1881-01-01", { valid_daterange: range("1881-01-01", "1990-01-01") }),
      station("SUMMIT", 42.283, "1881-01-01", { elev: 5000 }),
      station("CAMPUS", 42.3, "1881-03-01"),
    ],
    records: { "CAMPUS 2": complete },
  });
  const records = await load(request, place, [day, night]);
  assert.deepEqual(names(), ["CAMPUS 2"]);
  assert.equal(asked[0].edate, "2026-12-22");
  assert.deepEqual([...asked[0].elems[0].groupby], ["year", "12-23", "12-24"]);
  const { miles, ...facts } = stationFacts(records);
  assert.deepEqual(facts, { name: "CAMPUS", isOfficial: false, since: "1881" });
  assert.ok(Math.abs(miles - 1.4) < 0.1, `${miles} miles`);
});

test("skips a station whose records are based on too few years", async () => {
  const { request, names } = acis({
    stations: [station("GAPS", 42.281, "1881-01-01"), station("CAMPUS", 42.3, "1881-01-01")],
    records: {
      "GAPS 2": [complete[0].map(([record]) => [record, "12"]), complete[1]],
      "CAMPUS 2": complete,
    },
  });
  assert.equal((await load(request, place, [day, night])).station.name, "CAMPUS");
  assert.deepEqual(names(), ["GAPS 2", "CAMPUS 2"]);
});

test("falls back to the nearest official NWS site", async () => {
  const airport = (code, lat) => station(code, lat, "1998-01-01", { sids: ["1 1", code + " 3"] });
  const { request, names } = acis({
    stations: [airport("TOL", 41.6), airport("DTW", 42.0), airport("ARB", 42.2)],
    sites: [site("TOL"), site("DTW")],
    records: { "DTWthr 9": complete },
  });
  const records = await load(request, place, [day, night]);
  assert.deepEqual(names(), ["DTWthr 9"]);
  const { miles, ...facts } = stationFacts(records);
  assert.deepEqual(facts, { name: "DTW Area", isOfficial: true, since: "1874" });
  assert.equal(Math.round(miles), 19);
});

test("no stations or no periods means no records", async () => {
  assert.equal(await load(acis({}).request, place, [day]), null);
  assert.equal(await load(acis({}).request, place, []), null);
});

test("a day has the record high, and a night the low of the date it ends", async () => {
  const { request } = acis({
    stations: [station("CAMPUS", 42.3, "1881-01-01")],
    records: { "CAMPUS 2": complete },
  });
  const records = await load(request, place, [day, night]);
  assert.deepEqual({ ...find(day, records).record }, { value: 61, year: "2015" });
  assert.deepEqual({ ...find(night, records).record }, { value: -10, year: "1983" });
  const later = find({ ...day, startTime: "2027-01-05T06:00:00-05:00" }, records);
  assert.deepEqual({ ...later }, { record: null, average: null });
});

test("without a day or night value, the name decides which record and date to use", async () => {
  const { request, asked } = acis({
    stations: [station("CAMPUS", 42.3, "1881-01-01")],
    records: { "CAMPUS 2": complete },
  });
  const today = { ...day, name: "Today", isDaytime: undefined, endTime: "2026-12-23T18:00:00-05:00" };
  const tonight = { ...night, name: "Tonight", isDaytime: null };
  const records = await load(request, place, [today, tonight]);
  assert.deepEqual([...asked[0].elems[0].groupby], ["year", "12-23", "12-24"]);
  assert.deepEqual({ ...find(today, records).record }, { value: 61, year: "2015" });
  assert.deepEqual({ ...find(tonight, records).record }, { value: -10, year: "1983" });
});

/** Fake localStorage. */
function fakeStorage() {
  const items = new Map();
  return {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => void items.set(key, value),
    removeItem: (key) => void items.delete(key),
    text: () => [...items.values()].join(),
  };
}

test("reloading on the same day shows the saved records without any requests", async () => {
  const storage = fakeStorage();
  const { request } = acis({
    stations: [station("CAMPUS", 42.3, "1881-01-01")],
    records: { "CAMPUS 2": complete },
  });
  await load(request, place, [day, night], storage);

  const saved = loadSaved(place, [day, night], storage);
  assert.deepEqual({ ...find(day, saved).record }, { value: 61, year: "2015" });
  assert.deepEqual({ ...find(night, saved).record }, { value: -10, year: "1983" });
  assert.equal(stationFacts(saved).name, "CAMPUS");

  const records = await load(noRequests, place, [day, night], storage);
  assert.deepEqual({ ...find(night, records).record }, { value: -10, year: "1983" });
});

/* Each station's records are all from one year, which shows where a record came from */
const span = ["11-30", "12-28", "12-29", "12-30", "12-31", "01-01", "01-02", "01-03", "01-04"];
const allRecords = (year) => [
  span.map((date) => row("60", `${year}-${date}`)),
  span.map((date) => row("-5", `${year}-${date}`)),
];
const dayOn = (date) => ({ isDaytime: true, startTime: date + "T06:00:00-05:00", temperature: 30 });
const forecast = (...dates) => dates.map(dayOn);
const campus = station("CAMPUS", 42.3, "1881-01-01");
const airport = station("AIRPORT", 42.35, "1881-01-01");
const near = { ...place, lat: place.lat + 0.01 };
const far = { ...place, lat: place.lat + 0.02 };

/** Fake ACIS where each station has all of its records, and requests are noted. */
function twoStations() {
  const fake = acis({
    stations: [campus, airport],
    records: { "CAMPUS 2": allRecords(1901), "AIRPORT 2": allRecords(1902) },
  });
  const methods = [];
  const request = (method, params) => {
    methods.push(method === "StnData" && isForAverages(params) ? "averages" : method);
    return fake.request(method, params);
  };
  return { ...fake, request, methods };
}

/** The year of each period's record, or null where there is none. */
const years = (records, periods) =>
  periods.map((period) => {
    const record = records && find(period, records).record;
    return record ? record.year : null;
  });

/** Storage with CAMPUS records for the dates, found on the first one. */
async function visited(...dates) {
  const storage = fakeStorage();
  await load(twoStations().request, place, forecast(...dates), storage);
  return storage;
}

const failing = async () => {
  throw new Error("ACIS is down");
};

test("the next day, requests only the new date, from the saved station, across New Year", async () => {
  const storage = await visited("2026-12-29", "2026-12-30", "2026-12-31");
  const periods = forecast("2026-12-30", "2026-12-31", "2027-01-01");
  assert.deepEqual(years(loadSaved(place, periods, storage), periods), ["1901", "1901", null]);

  const { request, methods, asked } = twoStations();
  const records = await load(request, place, periods, storage);
  assert.deepEqual(years(records, periods), ["1901", "1901", "1901"]);
  assert.deepEqual(methods, ["StnData", "averages"]);
  assert.equal(asked[0].sid, "CAMPUS 2");
  assert.equal(asked[0].edate, "2026-12-29");
  assert.deepEqual([...asked[0].elems[0].groupby], ["year", "01-01", "01-01"]);

  assert.deepEqual(years(loadSaved(place, periods, storage), periods), ["1901", "1901", "1901"]);
});

test("deletes dates that have passed, including last year's", async () => {
  const storage = await visited("2026-12-30", "2026-12-31", "2027-01-01");
  loadSaved(place, forecast("2027-01-01"), storage);
  assert.doesNotMatch(storage.text(), /2026-12-3[01]":/);
  assert.match(storage.text(), /2027-01-01":/);
});

test("a location within a mile uses the saved records, and one farther away doesn't", async () => {
  const periods = forecast("2026-12-30");
  const storage = await visited("2026-12-30");
  assert.deepEqual(years(loadSaved(near, periods, storage), periods), ["1901"]);
  assert.equal(loadSaved(far, periods, storage), null);

  const { request, methods } = twoStations();
  await load(request, far, periods, storage);
  assert.deepEqual(methods, ["StnMeta", "StnData", "averages"]);
  assert.deepEqual(years(loadSaved(far, periods, storage), periods), ["1901"]);
  assert.equal(loadSaved(place, periods, storage), null, "keeps only the last location");
});

test("short moves don't add up to a mile without a new search", async () => {
  const storage = await visited("2026-12-30");
  const { request, methods } = twoStations();
  await load(request, near, forecast("2026-12-31"), storage);
  assert.deepEqual(methods, ["StnData", "averages"]);
  assert.equal(loadSaved(far, forecast("2026-12-31"), storage), null);
});

test("a search that is canceled partway doesn't replace the current location's records", async () => {
  const storage = fakeStorage();
  const periods = forecast("2026-12-30");
  const { request } = twoStations();
  let cancel;
  const canceled = new Promise((resolve, reject) => (cancel = reject));
  const partway = (method, params) => (method === "StnMeta" ? request(method, params) : canceled);
  const previous = load(partway, place, periods, storage);
  await load(request, far, periods, storage);
  cancel(new Error("Canceled"));
  await assert.rejects(previous, /Canceled/);
  assert.deepEqual(years(loadSaved(far, periods, storage), periods), ["1901"]);
});

test("searches again after 30 days, and replaces all the records if the station changes", async () => {
  const storage = await visited("2026-11-30", "2026-12-29", "2026-12-30", "2026-12-31");
  const onlyAirport = acis({ stations: [airport], records: { "AIRPORT 2": allRecords(1902) } });

  const day29 = forecast("2026-12-29", "2026-12-30", "2026-12-31");
  assert.deepEqual(years(await load(onlyAirport.request, place, day29, storage), day29), ["1901", "1901", "1901"]);

  const day30 = day29.slice(1);
  assert.deepEqual(years(await load(onlyAirport.request, place, day30, storage), day30), ["1902", "1902"]);
  assert.deepEqual(years(loadSaved(place, day30, storage), day30), ["1902", "1902"]);
});

test("keeps adding new dates from the saved station while the 30-day search fails or finds nothing", async () => {
  const periods = forecast("2026-12-30", "2026-12-31");
  const { request } = twoStations();
  const searches = {
    fails: failing,
    "finds nothing": async () => ({ meta: [] }),
  };
  for (const [name, search] of Object.entries(searches)) {
    const storage = await visited("2026-11-30", "2026-12-30");
    const partial = (method, params) => (method === "StnMeta" ? search : request)(method, params);
    assert.deepEqual(years(await load(partial, place, periods, storage), periods), ["1901", "1901"], name);

    const methods = [];
    await load((method, params) => (methods.push(method), request(method, params)), place, periods, storage);
    assert.equal(methods[0], "StnMeta", "searches again on the next visit");
  }
});

test("searches again if the saved station has no record for a new date, without mixing stations", async () => {
  const storage = await visited("2026-12-29", "2026-12-30");
  const periods = forecast("2026-12-30", "2026-12-31");
  const gap = allRecords(1901).map((rows) => rows.filter(([[, date]]) => !date.endsWith("12-31")));
  const { request, names } = acis({
    stations: [campus, airport],
    records: { "CAMPUS 2": gap, "AIRPORT 2": allRecords(1902) },
  });
  const records = await load(request, place, periods, storage);
  assert.equal(names().at(-1), "AIRPORT 2");
  assert.deepEqual(years(records, periods), ["1902", "1902"]);
  assert.equal(stationFacts(loadSaved(place, periods, storage)).name, "AIRPORT");
});

test("keeps the saved records that still apply when a request fails or finds nothing", async () => {
  const storage = await visited("2026-12-29", "2026-12-30");
  const periods = forecast("2026-12-30", "2026-12-31");
  await assert.rejects(load(failing, place, periods, storage), /ACIS is down/);
  assert.deepEqual(years(loadSaved(place, periods, storage), periods), ["1901", null]);

  const records = await load(acis({}).request, place, periods, storage);
  assert.deepEqual(years(records, periods), ["1901", null]);
  assert.deepEqual(years(loadSaved(place, periods, storage), periods), ["1901", null]);
});

test("loads records when storage is blocked, full or unreadable", async () => {
  const periods = forecast("2026-12-30");
  const throws = () => {
    throw new Error("QuotaExceededError");
  };
  const unreadable = (text) => ({ ...fakeStorage(), getItem: () => text });
  const storages = {
    blocked: null,
    full: { ...fakeStorage(), setItem: throws },
    "always throws": { getItem: throws, setItem: throws, removeItem: throws },
    "not JSON": unreadable("{oops"),
    "JSON null": unreadable("null"),
    "missing fields": unreadable('{"lat":42.28,"lon":-83.74}'),
    "no station": unreadable('{"lat":42.28,"lon":-83.74,"searchedOn":"2026-12-30","byDate":{}}'),
    "no station name": unreadable(
      '{"lat":42.28,"lon":-83.74,"searchedOn":"2026-12-30","byDate":{},' +
        '"station":{"miles":1,"valid_daterange":[["1881-01-01","2026-12-22"]]}}'
    ),
  };
  for (const [name, storage] of Object.entries(storages)) {
    assert.equal(loadSaved(place, periods, storage), null, name);
    const records = await load(twoStations().request, place, periods, storage);
    assert.deepEqual(years(records, periods), ["1901"], name);
  }
});

const states = (updates) => updates.map(({ isLoading, isFresh }) => ({ isLoading, isFresh }));
const FIRST = { isLoading: true, isFresh: false };
const FRESH = { isLoading: false, isFresh: true };
const DONE = { isLoading: false, isFresh: false };
const noRequests = () => assert.fail("made a request");

test("one call gives the saved records right away, then the fresh ones", async () => {
  const storage = await visited("2026-12-29", "2026-12-30");
  const periods = forecast("2026-12-30", "2026-12-31");
  const { updates, finished } = follow(create({ storage }), twoStations().request, place, periods);
  assert.deepEqual(years(updates[0].records, periods), ["1901", null]);
  await finished;
  assert.deepEqual(states(updates), [FIRST, FRESH]);
  assert.deepEqual(years(updates[1].records, periods), ["1901", "1901"]);
});

test("saved records that are complete aren't replaced", async () => {
  const storage = await visited("2026-12-30");
  const { updates, finished } = follow(create({ storage }), noRequests, place, forecast("2026-12-30"));
  await finished;
  assert.deepEqual(states(updates), [FIRST, DONE]);
  assert.equal(updates[1].records, updates[0].records);
});

test("a refresh with the same location and dates makes no requests, even without storage", async () => {
  const records = create({ storage: null });
  await follow(records, twoStations().request, place, forecast("2026-12-29", "2026-12-30")).finished;
  /* Also once the first date has passed */
  for (const periods of [forecast("2026-12-29", "2026-12-30"), forecast("2026-12-30")]) {
    const { updates, finished } = follow(records, noRequests, place, periods);
    await finished;
    assert.ok(updates.every((update) => !update.isLoading && !update.isFresh));
    assert.ok(years(updates[0].records, periods).every((year) => year === "1901"));
  }

  const { request, methods } = twoStations();
  await follow(records, request, place, forecast("2026-12-30", "2026-12-31")).finished;
  assert.ok(methods.length > 0, "a new date is requested");
});

test("a search that finds no station isn't repeated until the location changes", async () => {
  const records = create({ storage: fakeStorage() });
  const periods = forecast("2026-12-30");
  const first = follow(records, acis({}).request, place, periods);
  await first.finished;
  assert.equal(first.updates.at(-1).records, null);
  assert.equal(first.updates.at(-1).isLoading, false);

  const again = follow(records, noRequests, place, periods);
  await again.finished;
  assert.equal(again.updates.at(-1).records, null);

  const elsewhere = follow(records, twoStations().request, far, periods);
  await elsewhere.finished;
  assert.deepEqual(years(elsewhere.updates.at(-1).records, periods), ["1901"]);
});

test("a failure leaves the saved records, and trying again gets the rest", async () => {
  const storage = await visited("2026-12-29", "2026-12-30");
  const periods = forecast("2026-12-30", "2026-12-31");
  let isDown = true;
  const { request } = twoStations();
  const { updates, finished, retry } = follow(
    create({ storage }),
    (...args) => (isDown ? failing : request)(...args),
    place,
    periods
  );
  await assert.rejects(finished, /ACIS is down/);
  assert.deepEqual(states(updates), [FIRST, DONE]);
  assert.deepEqual(years(updates[1].records, periods), ["1901", null]);

  isDown = false;
  await retry();
  assert.deepEqual(states(updates.slice(2)), [FIRST, FRESH]);
  assert.deepEqual(years(updates[3].records, periods), ["1901", "1901"]);
});

test("a 30-day search that fails is a failure if the saved station lacks a date", async () => {
  const storage = await visited("2026-11-30", "2026-12-30");
  const { request } = acis({ records: {} });
  const partial = (method, params) => (method === "StnMeta" ? failing() : request(method, params));
  const periods = forecast("2026-12-30", "2026-12-31");
  const { updates, finished } = follow(create({ storage }), partial, place, periods);
  await assert.rejects(finished, /ACIS is down/);
  assert.deepEqual(years(updates.at(-1).records, periods), ["1901", null]);
});

/** Change what is saved, as if another version had saved it. */
function rewrite(storage, change) {
  const saved = JSON.parse(storage.text());
  change(saved);
  storage.setItem("better-weather-records", JSON.stringify(saved));
}

test("data saved by another version, so without averages, is thrown away and looked up again", async () => {
  const periods = forecast("2026-12-30");
  for (const version of [undefined, 0, 1, 99]) {
    const storage = await visited("2026-12-30");
    rewrite(storage, (saved) => (saved.version = version));
    assert.equal(loadSaved(place, periods, storage), null);
    assert.equal(storage.text(), "");

    const { request, methods } = twoStations();
    await load(request, place, periods, storage);
    assert.deepEqual(methods, ["StnMeta", "StnData", "averages"]);
    assert.deepEqual(years(await load(noRequests, place, periods, storage), periods), ["1901"]);
  }
});

/** The average for each period, or null where there is none. */
const averagesOf = (records, periods) =>
  periods.map((period) => (records ? find(period, records).average : null));
const nightBefore = (date) => ({ isDaytime: false, endTime: date + "T06:00:00-05:00" });

test("a day has the average high, and a night the average low of the date it ends", async () => {
  const data = [
    ["2026-12-29", "34", "20"],
    ["2026-12-30", "33", "0"],
    ["2026-12-31", "-1", "-12"],
  ];
  const { request } = acis({
    stations: [campus],
    records: { "CAMPUS 2": allRecords(1901) },
    averages: { "CAMPUS 2": { data } },
  });
  const periods = [
    dayOn("2026-12-29"),
    nightBefore("2026-12-30"),
    dayOn("2026-12-30"),
    nightBefore("2026-12-31"),
    dayOn("2026-12-31"),
  ];
  assert.deepEqual(averagesOf(await load(request, place, periods), periods), [34, 0, 33, -12, -1]);
});

test("averages are for 1991–2020 and only the forecast's dates, and are saved", async () => {
  const storage = fakeStorage();
  const periods = forecast("2026-12-31", "2027-01-01");
  const asked = [];
  const { request } = twoStations();
  await load((method, params) => (asked.push(params), request(method, params)), place, periods, storage);
  const params = asked.at(-1);
  assert.deepEqual([params.sdate, params.edate], ["2026-12-31", "2027-01-01"]);
  assert.deepEqual(params.elems.map(({ name, normal }) => [name, normal]), [["maxt", "91"], ["mint", "91"]]);
  assert.deepEqual(averagesOf(await load(noRequests, place, periods, storage), periods), [34, 34]);
});

const missing = (...values) => ({ data: [["2026-12-30", ...values]] });
const bothRecords = { "CAMPUS 2": allRecords(1901), "AIRPORT 2": allRecords(1902) };

test("a station without averages is passed over for a nearby one with both", async () => {
  const periods = forecast("2026-12-30");
  for (const reply of [NO_DATA, missing("M", "M"), missing("34", "M"), { data: [] }]) {
    const { request, names } = acis({
      stations: [campus, airport],
      records: bothRecords,
      averages: { "CAMPUS 2": reply },
    });
    const records = await load(request, place, periods);
    assert.deepEqual(names(), ["CAMPUS 2", "AIRPORT 2"]);
    assert.equal(stationFacts(records).name, "AIRPORT");
    assert.deepEqual(years(records, periods), ["1902"]);
    assert.deepEqual(averagesOf(records, periods), [34]);
  }
});

test("with no nearby station that has both, uses the nearest with records, and only those", async () => {
  const periods = forecast("2026-12-30");
  const storage = fakeStorage();
  const { request } = acis({
    stations: [campus, airport],
    sites: [site("DTW")],
    records: { ...bothRecords, "DTWthr 9": allRecords(1903) },
    averages: { "CAMPUS 2": NO_DATA, "AIRPORT 2": NO_DATA },
  });
  const records = await load(request, place, periods, storage);
  assert.equal(stationFacts(records).name, "CAMPUS");
  assert.deepEqual(years(records, periods), ["1901"]);
  assert.deepEqual(averagesOf(records, periods), [null]);
  await load(noRequests, place, periods, storage);
});

test("averages from a station without records aren't used", async () => {
  const periods = forecast("2026-12-30");
  const { request } = acis({
    stations: [campus, airport],
    records: { "AIRPORT 2": allRecords(1902) },
    averages: { "AIRPORT 2": NO_DATA },
  });
  const records = await load(request, place, periods);
  assert.equal(stationFacts(records).name, "AIRPORT");
  assert.deepEqual(averagesOf(records, periods), [null]);
});

test("the nearest official site is used even without averages", async () => {
  const periods = forecast("2026-12-30");
  const code = (name, lat) => station(name, lat, "1998-01-01", { sids: [name + " 3"] });
  const { request } = acis({
    stations: [code("DTW", 42.0), code("TOL", 41.6)],
    sites: [site("DTW"), site("TOL")],
    records: { "DTWthr 9": allRecords(1903), "TOLthr 9": allRecords(1904) },
    averages: { "DTWthr 9": NO_DATA },
  });
  const records = await load(request, place, periods);
  assert.deepEqual(years(records, periods), ["1903"]);
  assert.deepEqual(averagesOf(records, periods), [null]);
});

test("nothing is shown until both the records and averages are here", async () => {
  let answer;
  const slow = () => new Promise((resolve) => (answer = resolve));
  const { request } = acis({ stations: [campus], records: bothRecords, averages: { "CAMPUS 2": slow } });
  const periods = forecast("2026-12-30");
  const { updates, finished } = follow(create({ storage: null }), request, place, periods);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(states(updates), [FIRST]);
  assert.equal(updates[0].records, null);
  answer(missing("34", "20"));
  await finished;
  assert.deepEqual(averagesOf(updates[1].records, periods), [34]);
});

/** Fake ACIS with one station, whose averages fail until isDown is false. */
function averagesDown(reply = failing) {
  const state = { isDown: true };
  const averages = (params) => (state.isDown ? reply() : everyDate(params));
  const fake = acis({ stations: [campus], records: bothRecords, averages: { "CAMPUS 2": averages } });
  return Object.assign(state, fake);
}

test("averages that fail leave the records, unsaved, and trying again gets both", async () => {
  /* The service also reports some failures in a reply that otherwise succeeds */
  for (const reply of [failing, async () => ({ error: "internal error" })]) {
    const storage = fakeStorage();
    const periods = forecast("2026-12-30");
    const service = averagesDown(reply);
    const { updates, finished, retry } = follow(create({ storage }), service.request, place, periods);
    await assert.rejects(finished);
    assert.deepEqual(states(updates), [FIRST, FRESH]);
    assert.deepEqual(years(updates[1].records, periods), ["1901"]);
    assert.deepEqual(averagesOf(updates[1].records, periods), [null]);
    assert.equal(storage.text(), "");

    await assert.rejects(retry());
    service.isDown = false;
    await retry();
    assert.deepEqual(years(updates[4].records, periods), ["1901"], "still shown while trying again");
    assert.deepEqual(states(updates.slice(-1)), [FRESH]);
    assert.deepEqual(averagesOf(updates.at(-1).records, periods), [34]);
    assert.deepEqual(averagesOf(loadSaved(place, periods, storage), periods), [34]);
  }
});

test("after averages failed, a refresh requests them again", async () => {
  const service = averagesDown();
  const records = create({ storage: null });
  const periods = forecast("2026-12-30");
  await assert.rejects(follow(records, service.request, place, periods).finished);
  service.isDown = false;
  const { updates, finished } = follow(records, service.request, place, periods);
  await finished;
  assert.deepEqual(years(updates[0].records, periods), ["1901"]);
  assert.deepEqual(averagesOf(updates.at(-1).records, periods), [34]);
});

test("averages that fail for a new date leave the saved ones and all the records", async () => {
  const storage = await visited("2026-12-29", "2026-12-30");
  const periods = forecast("2026-12-30", "2026-12-31");
  const { updates, finished } = follow(create({ storage }), averagesDown().request, place, periods);
  await assert.rejects(finished, /ACIS is down/);
  assert.deepEqual(years(updates.at(-1).records, periods), ["1901", "1901"]);
  assert.deepEqual(averagesOf(updates.at(-1).records, periods), [34, null]);
  assert.doesNotMatch(storage.text(), /2026-12-31":/);
});

test("a failure while looking for a station with both leaves the nearest one's records", async () => {
  const periods = forecast("2026-12-30");
  const { request } = acis({
    stations: [campus, airport],
    records: bothRecords,
    averages: { "CAMPUS 2": NO_DATA },
  });
  const partial = (method, params) => (params.sid === "AIRPORT 2" ? failing() : request(method, params));
  const { updates, finished } = follow(create({ storage: null }), partial, place, periods);
  await assert.rejects(finished, /ACIS is down/);
  assert.deepEqual(years(updates.at(-1).records, periods), ["1901"]);
});

test("a 30-day search whose averages fail keeps the saved station, which has both", async () => {
  const storage = await visited("2026-11-30", "2026-12-30");
  const { request } = acis({
    stations: [airport],
    records: bothRecords,
    averages: { "AIRPORT 2": failing },
  });
  const periods = forecast("2026-12-30", "2026-12-31");
  const records = await load(request, place, periods, storage);
  assert.deepEqual(years(records, periods), ["1901", "1901"]);
  assert.deepEqual(averagesOf(records, periods), [34, 34]);
});

test("a 30-day search whose averages fail still gives its records if the saved station fails too", async () => {
  const storage = await visited("2026-11-30", "2026-12-30");
  const { request } = acis({
    stations: [airport],
    records: bothRecords,
    averages: { "AIRPORT 2": failing },
  });
  const partial = (method, params) => (params.sid === "CAMPUS 2" ? failing() : request(method, params));
  const periods = forecast("2026-12-30", "2026-12-31");
  const { updates, finished } = follow(create({ storage }), partial, place, periods);
  await assert.rejects(finished, /ACIS is down/);
  assert.deepEqual(years(updates.at(-1).records, periods), ["1902", "1902"]);
});

test("after averages failed, a refresh with a new date keeps the records already shown", async () => {
  const records = create({ storage: fakeStorage() });
  const first = follow(records, averagesDown().request, place, forecast("2026-12-29", "2026-12-30"));
  await assert.rejects(first.finished);

  const periods = forecast("2026-12-30", "2026-12-31");
  const { updates, finished } = follow(records, failing, place, periods);
  await assert.rejects(finished, /ACIS is down/);
  assert.deepEqual(states(updates), [FIRST, DONE]);
  for (const update of updates) assert.deepEqual(years(update.records, periods), ["1901", null]);

  const elsewhere = follow(records, failing, far, periods);
  await assert.rejects(elsewhere.finished);
  assert.equal(elsewhere.updates.at(-1).records, null, "only for the same location");
});

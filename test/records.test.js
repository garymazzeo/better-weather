"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const window = {};
const source = fs.readFileSync(path.join(__dirname, "..", "js", "records.js"), "utf8");
vm.runInNewContext(source, { window });
const { load, describe, describeSource } = window.BetterWeatherRecords;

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

/** Fake ACIS. Looks up records by station id, and notes which were asked for. */
function acis({ stations = [], sites = [], records = {} }) {
  const asked = [];
  const request = async (method, params) => {
    if (method === "StnMeta") return { meta: params.bbox ? stations : sites };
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
  assert.equal(describeSource(records), "Records from Campus, 1 mile away · since 1881");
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
  assert.equal(
    describeSource(records),
    "Records from Dtw Area, 19 miles away (nearest official NWS climate site) · since 1874"
  );
});

test("no stations or no periods means no records", async () => {
  assert.equal(await load(acis({}).request, place, [day]), null);
  assert.equal(await load(acis({}).request, place, []), null);
});

test("a day shows the record high, and a night the low of the date it ends", async () => {
  const { request } = acis({
    stations: [station("CAMPUS", 42.3, "1881-01-01")],
    records: { "CAMPUS 2": complete },
  });
  const records = await load(request, place, [day, night]);
  const text = (period, temperature) => {
    const { text, near } = describe({ ...period, temperature }, records);
    return [text, near];
  };
  assert.deepEqual(text(day, 40), ["Record high 61° (2015)", false]);
  assert.deepEqual(text(day, 57), ["Record high 61° (2015)", false]);
  assert.deepEqual(text(day, 58), ["Near record high 61° (2015)", true]);
  assert.deepEqual(text(day, 61), ["Ties record high 61° (2015)", true]);
  assert.deepEqual(text(day, 62), ["Above record high 61° (2015)", true]);
  assert.deepEqual(text(night, 27), ["Record low -10° (1983)", false]);
  assert.deepEqual(text(night, -8), ["Near record low -10° (1983)", true]);
  assert.deepEqual(text(night, -11), ["Below record low -10° (1983)", true]);
  assert.equal(describe({ ...day, temperature: null }, records), null);
  assert.equal(describe({ ...day, startTime: "2027-01-05T06:00:00-05:00" }, records), null);
});

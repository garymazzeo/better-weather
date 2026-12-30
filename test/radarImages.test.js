"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { regionFor, readTimes, chooseTimes, tileUrl } =
  require("../js/radarImages.js").BetterWeatherRadarImages;

test("each location uses the radar region that covers it", () => {
  const locations = {
    "Ann Arbor": [42.28, -83.78, "conus"],
    "Key West": [24.56, -81.78, "conus"],
    "Cape Flattery": [48.38, -124.72, "conus"],
    Anchorage: [61.22, -149.9, "alaska"],
    Ketchikan: [55.34, -131.65, "alaska"],
    Honolulu: [21.31, -157.86, "hawaii"],
    "San Juan": [18.47, -66.11, "carib"],
    "Saint Croix": [17.73, -64.73, "carib"],
    Guam: [13.44, 144.79, "guam"],
    Saipan: [15.18, 145.75, "guam"],
  };
  for (const [name, [lat, lon, region]] of Object.entries(locations)) {
    assert.equal(regionFor(lat, lon), region, name);
  }
});

test("a location that no region covers has none", () => {
  assert.equal(regionFor(-14.28, -170.7), null, "American Samoa");
  assert.equal(regionFor(52.9, 173.2), null, "Attu");
});

const START = Date.parse("2026-12-25T15:00:00Z");
const minutes = (...list) => list.map((n) => new Date(START + n * 60000).toISOString());

test("the times come from the service's list", () => {
  const xml =
    '<Layer><Name>x</Name><Dimension name="time" default="current" units="ISO8601">' +
    "2026-12-25T15:02:00.000Z, 2026-12-25T15:00:00.000Z</Dimension></Layer>";
  assert.deepEqual(readTimes(xml), minutes(0, 2));
});

test("a list that is empty, missing or not times has no times", () => {
  assert.deepEqual(readTimes('<Dimension name="time" units="ISO8601"/>'), []);
  assert.deepEqual(readTimes('<Dimension name="time"></Dimension>'), []);
  assert.deepEqual(readTimes('<Dimension name="time">current</Dimension>'), []);
  assert.deepEqual(readTimes("<ServiceException/>"), []);
});

test("the past hour is 13 images about 5 minutes apart, ending with the latest", () => {
  /* 2 hours of images, 2 minutes apart */
  const all = minutes(...Array.from({ length: 61 }, (_, i) => i * 2));
  const chosen = chooseTimes(all);
  assert.equal(chosen.length, 13);
  assert.equal(chosen[0], minutes(60)[0]);
  assert.equal(chosen[12], minutes(120)[0]);
  const gaps = chosen.slice(1).map((time, i) => (Date.parse(time) - Date.parse(chosen[i])) / 60000);
  assert.ok(gaps.every((gap) => gap >= 4 && gap <= 6), gaps.join());
});

test("a short list gives each of its images once", () => {
  assert.deepEqual(chooseTimes(minutes(0, 2, 4)), minutes(0, 4));
  assert.deepEqual(chooseTimes(minutes(0, 5, 10)), minutes(0, 5, 10));
  assert.deepEqual(chooseTimes(minutes(0)), minutes(0));
  assert.deepEqual(chooseTimes([]), []);
});

test("images from before the past hour aren't used to fill a gap", () => {
  assert.deepEqual(chooseTimes(minutes(0, 90, 120)), minutes(90, 120));
});

test("an image is requested for its region and time", () => {
  const url = tileUrl("guam", minutes(0)[0]);
  assert.match(url, /^https:\/\/opengeo\.ncep\.noaa\.gov\/geoserver\/guam\/guam_bref_qcd\/ows\?/);
  assert.match(url, /layers=guam_bref_qcd&/);
  assert.match(url, /time=2026-12-25T15%3A00%3A00\.000Z/);
  assert.match(url, /bbox=\{bbox-epsg-3857\}/);
});

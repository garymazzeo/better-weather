"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { openPage, points, list } = require("./helpers/page.js");

const HOURS = "2026-12-29T15:00:00+00:00/PT6H";
const GRID = {
  properties: {
    temperature: { values: [{ validTime: HOURS, value: 0 }] },
    skyCover: { values: [{ validTime: HOURS, value: 100 }] },
  },
};
const PERIODS = { properties: { periods: [] } };

function product(...titles) {
  const sections = titles.map((title) => `.${title}...\nText of ${title}.\n\n&&\n`);
  return { issuingOffice: "DTX", productText: sections.join("\n") + "\n$$\n" };
}

async function answerForecast(page, periods = PERIODS) {
  await page.answer("points.php", points("DTX", "Ann Arbor"));
  await page.answer("gridpoints/DTX/1,1/forecast", periods);
  await page.answer("gridpoints/DTX/1,1", GRID);
}

async function answerDiscussion(page, id, ...titles) {
  await page.answer("locations/DTX", list(id));
  await page.answer("products/" + id, product(...titles));
}

const sections = (page) => page.get("discussion-sections").children;
const isOpen = (page) => sections(page).map((details) => !!details.open);

test("the hour slider says the weather with the time", async () => {
  const page = openPage({ hasModules: true });
  await answerForecast(page);
  const slider = page.get("hour-slider");
  slider.value = "2";
  slider.fire("input");
  assert.match(slider.getAttribute("aria-valuetext"), /5 PM: 32°, cloudy$/);
  assert.match(page.get("hour-when").textContent, /5 PM$/);
});

test("the page title has the place and its weather this hour", async () => {
  const page = openPage({ hasModules: true });
  await page.answer("points.php", points("DTX", "Ann Arbor"));
  assert.equal(page.document.title, "Ann Arbor — Better Weather");
  await page.answer("gridpoints/DTX/1,1/forecast", PERIODS);
  await page.answer("gridpoints/DTX/1,1", {
    properties: {
      temperature: {
        values: [
          { validTime: "2026-12-29T15:00:00+00:00/PT1H", value: 0 },
          { validTime: "2026-12-29T16:00:00+00:00/PT1H", value: 5 },
        ],
      },
      skyCover: { values: [{ validTime: "2026-12-29T15:00:00+00:00/PT2H", value: 100 }] },
    },
  });
  assert.equal(page.document.title, "Ann Arbor, 32° Cloudy — Better Weather");
  page.wait(61);
  assert.equal(page.document.title, "Ann Arbor, 41° Cloudy — Better Weather");
  page.wait(60);
  assert.equal(page.document.title, "Ann Arbor — Better Weather");
});

test("the page title doesn't show the last place's weather for a new one", async () => {
  const page = openPage({ hasModules: true });
  await answerForecast(page);
  await answerDiscussion(page, "a", "SHORT TERM");
  page.submit("60601");
  await page.answer("geocode.php", { lat: 41.88, lon: -87.62 });
  await page.answer("points.php", points("LOT", "Chicago"));
  assert.equal(page.document.title, "Chicago — Better Weather");
});

test("a short time away doesn't reload the forecast, but a longer one does", async () => {
  const page = openPage({ hasModules: true });
  await answerForecast(page);
  await answerDiscussion(page, "a", "SHORT TERM");
  page.returnAfter(5);
  assert.equal(page.requestCount(), 0);
  page.returnAfter(6);
  assert.equal(page.requestCount(), 1);
});

test("a forecast that failed is requested again after a short time", async () => {
  const page = openPage({ hasModules: true });
  await page.answer("points.php", { error: "Unavailable" }, false);
  page.returnAfter(1);
  assert.equal(page.requestCount(), 1);
});

test("a missing discussion doesn't make a short time away reload everything", async () => {
  const page = openPage({ hasModules: true });
  await answerForecast(page);
  await page.answer("locations/DTX", { "@graph": [] });
  page.returnAfter(1);
  assert.equal(page.requestCount(), 0);
});

test("a refresh keeps the discussion sections the visitor opened or closed", async () => {
  const page = openPage({ hasModules: true });
  await answerForecast(page);
  await answerDiscussion(page, "a", "SHORT TERM", "LONG TERM", "FIRE WEATHER");
  assert.deepEqual(isOpen(page), [true, true, false]);
  sections(page)[0].open = false;
  sections(page)[2].open = true;

  page.returnAfter(30);
  await answerForecast(page);
  await answerDiscussion(page, "b", "UPDATE", "SHORT TERM", "LONG TERM", "FIRE WEATHER");
  assert.deepEqual(isOpen(page), [true, false, true, true]);
});

test("a refresh leaves an unchanged discussion alone, and so the focus in it", async () => {
  const page = openPage({ hasModules: true });
  await answerForecast(page);
  await answerDiscussion(page, "a", "SHORT TERM", "LONG TERM");
  const before = [...sections(page)];
  page.returnAfter(30);
  await answerForecast(page);
  await answerDiscussion(page, "a", "SHORT TERM", "LONG TERM");
  assert.ok(before.length === 2 && before.every((el, i) => el === sections(page)[i]));
});

test("a refresh with a new discussion keeps the focus on the same section", async () => {
  const page = openPage({ hasModules: true });
  await answerForecast(page);
  await answerDiscussion(page, "a", "SHORT TERM", "LONG TERM");
  sections(page)[1].children[0].focus();
  page.returnAfter(30);
  await answerForecast(page);
  await answerDiscussion(page, "b", "UPDATE", "SHORT TERM", "LONG TERM");
  assert.ok(page.document.activeElement === sections(page)[2].children[0]);
});

test("a new place opens the first discussion sections, whatever was open before", async () => {
  const page = openPage({ hasModules: true });
  await answerForecast(page);
  await answerDiscussion(page, "a", "SHORT TERM", "LONG TERM");
  sections(page)[0].open = false;
  page.submit("48104");
  await page.answer("geocode.php", { lat: 42.28, lon: -83.74 });
  await answerForecast(page);
  await answerDiscussion(page, "a", "SHORT TERM", "LONG TERM");
  assert.deepEqual(isOpen(page), [true, true]);
});

test("loading a place doesn't disable the control with the focus, or accept another", async () => {
  const page = openPage({ hasModules: true });
  await answerForecast(page);
  await answerDiscussion(page, "a", "SHORT TERM");
  page.submit("48104");
  assert.equal(page.requestCount(), 1);
  for (const id of ["btn-load-place", "btn-geolocate", "btn-change-location"]) {
    assert.ok(!page.get(id).disabled, id);
    assert.equal(page.get(id).getAttribute("aria-disabled"), "true", id);
  }
  page.submit("60601");
  page.get("btn-change-location").fire("click");
  assert.equal(page.requestCount(), 1);
  assert.equal(page.get("location-dialog").open, false);

  await page.answer("geocode.php", { lat: 42.28, lon: -83.74 });
  await answerForecast(page);
  assert.equal(page.get("btn-load-place").getAttribute("aria-disabled"), null);
});

test("the focus moves to the Change button when the first place replaces the form", async () => {
  const page = openPage({ isFirstVisit: true, hasModules: true });
  const field = page.get("section-location-hero").querySelector("input");
  field.focus();
  page.submit("48104");
  await page.answer("geocode.php", { lat: 42.28, lon: -83.74 });
  await answerForecast(page);
  assert.equal(page.get("section-location-hero").hidden, true);
  assert.ok(page.document.activeElement === page.get("btn-change-location"));
});

test("the focus moves to the Change button when loading hides what had it", async () => {
  const page = openPage({ hasModules: true });
  await answerForecast(page);
  await answerDiscussion(page, "a", "SHORT TERM");
  page.submit("48104");
  page.get("section-chart").querySelector("input").focus();
  await page.answer("geocode.php", { lat: 42.28, lon: -83.74 });
  assert.ok(page.document.activeElement === page.get("btn-change-location"));
});

/** Records that take one request, as {name}, and are then saved. */
function fakeRecords() {
  const saved = [];
  return {
    saved,
    load: (request) => request("StnData", {}).then((found) => (saved.push(found.name), found)),
    find: (period, { record }) => record,
    stationFacts: ({ name }) => ({ name, miles: 1, isOfficial: false, since: "1901" }),
  };
}

test("late records for the last location are neither shown nor saved", async () => {
  const records = fakeRecords();
  const page = openPage({ hasModules: true, records });
  await answerForecast(page);
  page.submit("60601");
  await page.answer("geocode.php", { lat: 41.88, lon: -87.62 });
  await answerForecast(page);
  await page.answer("StnData", { name: "Ann Arbor" });
  assert.equal(page.get("records-source").textContent, "");
  assert.ok(page.get("section-periods").classList.contains("records-loading"));
  await page.answer("StnData", { name: "Chicago" });
  assert.equal(page.get("records-source").textContent, "Records from Chicago, 1 mile away · since 1901");
  assert.ok(!page.get("section-periods").classList.contains("records-loading"));
  assert.deepEqual(records.saved, ["Chicago"]);
});

test("records that fail are left out without a message, and requested again on a refresh", async () => {
  const page = openPage({ hasModules: true, records: fakeRecords() });
  await answerForecast(page);
  await answerDiscussion(page, "a", "SHORT TERM");
  await page.answer("StnData", { error: "Down" }, false);
  assert.equal(page.get("status-banner").textContent, "");
  assert.equal(page.get("section-periods").hidden, false);
  assert.ok(!page.get("section-periods").classList.contains("records-loading"));

  page.returnAfter(30);
  await answerForecast(page);
  await answerDiscussion(page, "a", "SHORT TERM");
  await page.answer("StnData", { name: "Ann Arbor" });
  assert.equal(page.get("records-source").textContent, "Records from Ann Arbor, 1 mile away · since 1901");

  page.returnAfter(30);
  await answerForecast(page);
  await answerDiscussion(page, "a", "SHORT TERM");
  assert.equal(page.requestCount(), 0, "records that loaded are reused");
  assert.equal(page.get("records-source").textContent, "Records from Ann Arbor, 1 mile away · since 1901");
});

test("records still arrive if a refresh fails while they load", async () => {
  const page = openPage({ hasModules: true, records: fakeRecords() });
  await answerForecast(page);
  await answerDiscussion(page, "a", "SHORT TERM");
  page.returnAfter(30);
  await page.answer("points.php", { error: "Unavailable" }, false);
  await page.answer("StnData", { name: "Ann Arbor" });
  assert.equal(page.get("records-source").textContent, "Records from Ann Arbor, 1 mile away · since 1901");
  assert.ok(!page.get("section-periods").classList.contains("records-loading"));
});

test("a location without records doesn't show where the last one's came from", async () => {
  const records = { ...fakeRecords(), load: (request) => request("StnData", {}) };
  const page = openPage({ hasModules: true, records });
  await answerForecast(page);
  await page.answer("StnData", null);

  page.setRecords({ loadSaved: () => ({ name: "Chicago" }) });
  page.submit("60601");
  await page.answer("geocode.php", { lat: 41.88, lon: -87.62 });
  await answerForecast(page);
  await page.answer("StnData", { error: "Down" }, false);
  assert.equal(page.get("records-source").textContent, "Records from Chicago, 1 mile away · since 1901");

  page.setRecords({ loadSaved: () => null });
  page.submit("48104");
  await page.answer("geocode.php", { lat: 42.279, lon: -83.7838 });
  await answerForecast(page);
  assert.equal(page.get("records-source").textContent, "");
});

/** All the text in an element, in order. */
const texts = (el) => [el.textContent, ...el.children.flatMap(texts)].filter(Boolean);

test("the cards show the forecast right away, and each record once it arrives", async () => {
  const periods = [
    { name: "Today", isDaytime: true, temperature: 40, shortForecast: "Sunny" },
    { name: "Tonight", isDaytime: false, temperature: 27, shortForecast: "Clear" },
  ].map((period) => ({ ...period, endTime: "2026-12-30T06:00:00-05:00" }));
  const page = openPage({ hasModules: true, records: fakeRecords() });
  await answerForecast(page, { properties: { periods } });
  const cards = page.get("period-strip").children;
  assert.deepEqual(cards.map(texts), [["Today", "40°", "Sunny"], ["Tonight", "27°", "Clear"]]);
  assert.deepEqual(cards.map((card) => card.classList.contains("period-card--night")), [false, true]);

  await page.answer("StnData", { name: "Ann Arbor", record: { value: 41, year: "2015" } });
  assert.deepEqual(cards.map(texts), [
    ["Today", "40°", "Sunny", "Near record high 41° (2015)"],
    ["Tonight", "27°", "Clear", "Below record low 41° (2015)"],
  ]);
  const lines = cards.map((card) => card.children.at(-1));
  assert.ok(lines.every((line) => line.classList.contains("period-card__record--near")));
});

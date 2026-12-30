"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { openPage, points, list } = require("./helpers/page.js");

const HOURS = "2026-12-29T15:00:00+00:00/PT6H";
const GRID = {
  properties: {
    elevation: { unitCode: "wmoUnit:m", value: 259 },
    temperature: { values: [{ validTime: HOURS, value: 0 }] },
    skyCover: { values: [{ validTime: HOURS, value: 100 }] },
  },
};
/** Without dates, so that no records are requested. */
const PERIODS = { properties: { periods: [{ name: "Today", temperature: 40, shortForecast: "Sunny" }] } };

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

/** What a section says about its own loading, or "" */
const statusText = (page, id) => (page.get(id).hidden ? "" : plain(page.get(id + "-text").textContent));
/** Times can have a special space before AM and PM */
const plain = (text) => text.replaceAll("\u202f", " ");
const note = (page, name) => statusText(page, name + "-note");
const banner = (page) => statusText(page, "status-banner");
const shows = (page, name) => !page.get("section-" + name).hidden && !page.get(name + "-content").hidden;
const isWaiting = (page, name) =>
  !page.get("section-" + name).hidden && !page.get(name + "-skeleton").hidden;
const NAMES = ["periods", "chart", "discussion"];
const TITLES = {
  periods: "At a glance",
  chart: "the hourly charts",
  discussion: "the forecast discussion",
};
const DOWN = { error: "NWS request failed" };

/** Answer the requests of one section, successfully or not. */
async function answerSection(page, name, isUp = true, office = "DTX") {
  if (name === "discussion") {
    if (!isUp) return page.answer("locations/" + office, DOWN, false);
    await page.answer("locations/" + office, list("a"));
    return page.answer("products/a", product("SHORT TERM"));
  }
  if (name === "periods") return page.answer(`${office}/1,1/forecast`, isUp ? DAYS : DOWN, isUp);
  return page.answerExactly(`gridpoints/${office}/1,1`, isUp ? GRID : DOWN, isUp);
}

/** A page whose first load is over, except for records. */
async function openWith({ failing = [] } = {}) {
  const page = openPage({ hasModules: true });
  await page.answer("points.php", points("DTX", "Ann Arbor"));
  for (const name of NAMES) await answerSection(page, name, !failing.includes(name));
  return page;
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
  assert.deepEqual(page.requests(), ["products/types/AFD/locations/DTX"]);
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

const DAYS = {
  properties: {
    periods: [
      {
        name: "Today",
        isDaytime: true,
        temperature: 40,
        shortForecast: "Sunny",
        startTime: "2026-12-29T06:00:00-05:00",
        endTime: "2026-12-29T18:00:00-05:00",
      },
      {
        name: "Tonight",
        isDaytime: false,
        temperature: 27,
        shortForecast: "Clear",
        startTime: "2026-12-29T18:00:00-05:00",
        endTime: "2026-12-30T06:00:00-05:00",
      },
    ],
  },
};
const ANN_ARBOR = { name: "Ann Arbor", ll: [-83.78, 42.29] };
const CHICAGO = { name: "Chicago", ll: [-87.62, 41.89] };
const FROM_ANN_ARBOR =
  "Averages (1991–2020) and records (since 1901) from Ann Arbor, 1 mile away";
const FROM_CHICAGO = "Averages (1991–2020) and records (since 1901) from Chicago, 1 mile away";

const answerStation = (page, { name, ll }) => {
  const range = ["1901-01-01", "2026-12-28"];
  return page.answer("StnMeta", {
    meta: [{ name, ll, elev: 850, sids: [name + " 2"], valid_daterange: [range, range] }],
  });
};
/** Records and averages are requested in that order. */
const answerOnlyRecords = (page, high = "41", low = "28") => {
  const both = (value) => ["12-29", "12-30"].map((date) => [[value, "2015-" + date], "120"]);
  return page.answer("StnData", { smry: [both(high), both(low)] });
};
const answerAverages = (page) =>
  page.answer("StnData", { data: [["2026-12-29", "34", "20"], ["2026-12-30", "34", "20"]] });
const answerRecords = async (page, high, low) => {
  await answerOnlyRecords(page, high, low);
  await answerAverages(page);
};
const answerNoStation = async (page) => {
  await page.answer("StnMeta", { meta: [] });
  await page.answer("StnMeta", { meta: [] });
};
const answerDown = (page, method) => page.answer(method, { error: "Down" }, false);

const source = (page) => page.get("records-source").textContent;
const isLoadingRecords = (page) =>
  page.get("section-periods").classList.contains("records-loading");

/** A page with a forecast and discussion, still loading records. */
async function openForecast() {
  const page = openPage({ hasModules: true });
  await answerForecast(page, DAYS);
  await answerDiscussion(page, "a", "SHORT TERM");
  return page;
}

async function chooseChicago(page) {
  page.submit("60601");
  await page.answer("geocode.php", { lat: 41.88, lon: -87.62 });
  await answerForecast(page, DAYS);
}

test("late records for the last location are neither shown nor saved", async () => {
  const page = await openForecast();
  await answerStation(page, ANN_ARBOR);
  await chooseChicago(page);
  await answerRecords(page);
  assert.equal(source(page), "");
  assert.ok(isLoadingRecords(page));
  assert.equal(page.saved("better-weather-records"), undefined);
  await answerStation(page, CHICAGO);
  await answerRecords(page);
  assert.equal(source(page), FROM_CHICAGO);
  assert.ok(!isLoadingRecords(page));
  assert.match(page.saved("better-weather-records"), /Chicago/);
});

test("records that fail are left out without a message, and only they are requested again", async () => {
  const page = await openForecast();
  await answerDown(page, "StnMeta");
  assert.equal(page.get("status-banner-text").textContent, "");
  assert.equal(page.get("section-periods").hidden, false);
  assert.equal(source(page), "");
  assert.ok(!isLoadingRecords(page));

  page.returnAfter(1);
  assert.equal(page.requestCount(), 1);
  assert.equal(page.get("status-banner-text").textContent, "");
  await answerStation(page, ANN_ARBOR);
  await answerRecords(page);
  assert.equal(source(page), FROM_ANN_ARBOR);

  page.returnAfter(1);
  assert.equal(page.requestCount(), 0);
});

test("records that failed are requested again on a refresh, and then reused", async () => {
  const page = await openForecast();
  await answerDown(page, "StnMeta");
  page.returnAfter(30);
  await answerForecast(page, DAYS);
  await answerDiscussion(page, "a", "SHORT TERM");
  await answerStation(page, ANN_ARBOR);
  await answerRecords(page);
  assert.equal(source(page), FROM_ANN_ARBOR);

  page.returnAfter(30);
  await answerForecast(page, DAYS);
  await answerDiscussion(page, "a", "SHORT TERM");
  assert.equal(page.requestCount(), 0);
  assert.equal(source(page), FROM_ANN_ARBOR);
});

test("a location without a station isn't searched again", async () => {
  const page = await openForecast();
  await answerNoStation(page);
  assert.ok(!isLoadingRecords(page));
  page.returnAfter(1);
  assert.equal(page.requestCount(), 0);
  page.returnAfter(30);
  await answerForecast(page, DAYS);
  await answerDiscussion(page, "a", "SHORT TERM");
  assert.equal(page.requestCount(), 0);
});

test("records still arrive if a refresh fails while they load", async () => {
  const page = await openForecast();
  page.returnAfter(30);
  await page.answer("points.php", { error: "Unavailable" }, false);
  assert.equal(note(page, "periods"), "Couldn't update. Last updated 10:00 AM.");
  await answerStation(page, ANN_ARBOR);
  await answerRecords(page);
  assert.equal(source(page), FROM_ANN_ARBOR);
  assert.ok(!isLoadingRecords(page));
});

test("a location without records doesn't show where the last one's came from", async () => {
  const page = await openForecast();
  await answerStation(page, ANN_ARBOR);
  await answerRecords(page);
  await chooseChicago(page);
  assert.equal(source(page), "");
  await answerNoStation(page);
  assert.equal(source(page), "");
});

/** All the text in an element, in order. */
const texts = (el) => [el.textContent, ...el.children.flatMap(texts)].filter(Boolean);

test("the cards show the forecast right away, and each line once records and averages arrive", async () => {
  const page = await openForecast();
  const cards = page.get("period-strip").children;
  assert.deepEqual(cards.map(texts), [["Today", "40°", "Sunny"], ["Tonight", "27°", "Clear"]]);
  assert.deepEqual(cards.map((card) => card.classList.contains("period-card--night")), [false, true]);

  await answerStation(page, ANN_ARBOR);
  await answerOnlyRecords(page);
  assert.deepEqual(cards.map(texts), [["Today", "40°", "Sunny"], ["Tonight", "27°", "Clear"]]);
  assert.ok(isLoadingRecords(page));
  await answerAverages(page);
  assert.deepEqual(cards.map(texts), [
    ["Today", "40°", "Sunny", "Near record high 41° (2015)"],
    ["Tonight", "27°", "Clear", "Below record low 28° (2015)"],
  ]);
  const lines = cards.map((card) => card.children.at(-1));
  assert.ok(lines.every((line) => line.classList.contains("period-card__comparison--near-record")));
});

const lineTexts = (page) => page.get("period-strip").children.map((card) => card.children.at(-1).textContent);

test("a forecast that isn't near a record is compared with the average", async () => {
  const page = await openForecast();
  await answerStation(page, ANN_ARBOR);
  await answerRecords(page, "58", "-10");
  assert.deepEqual(lineTexts(page), ["6° above average", "7° above average"]);
  assert.equal(source(page), FROM_ANN_ARBOR);
});

test("averages that fail leave the records, and are requested again on return", async () => {
  const page = await openForecast();
  await answerStation(page, ANN_ARBOR);
  await answerOnlyRecords(page, "58", "-10");
  await answerDown(page, "StnData");
  const recordsOnly = ["Record high 58° (2015)", "Record low -10° (2015)"];
  assert.deepEqual(lineTexts(page), recordsOnly);
  assert.equal(source(page), "Records from Ann Arbor, 1 mile away · since 1901");
  assert.equal(page.get("status-banner-text").textContent, "");
  assert.ok(!isLoadingRecords(page));

  page.returnAfter(1);
  assert.deepEqual(lineTexts(page), recordsOnly);
  await answerStation(page, ANN_ARBOR);
  await answerRecords(page, "58", "-10");
  assert.deepEqual(lineTexts(page), ["6° above average", "7° above average"]);
  assert.equal(source(page), FROM_ANN_ARBOR);
  page.returnAfter(1);
  assert.equal(page.requestCount(), 0);
});

test("each section shows as soon as it is ready", async () => {
  for (const first of NAMES) {
    const page = openPage({ hasModules: true });
    assert.ok(NAMES.every((name) => isWaiting(page, name)));
    await page.answer("points.php", points("DTX", "Ann Arbor"));
    await answerSection(page, first);
    for (const name of NAMES) {
      assert.equal(shows(page, name), name === first, `${name} after ${first}`);
      assert.equal(isWaiting(page, name), name !== first, `${name} after ${first}`);
    }
  }
});

test("a section that fails says so, and the others still show", async () => {
  for (const failing of NAMES) {
    const page = await openWith({ failing: [failing] });
    for (const name of NAMES) {
      assert.equal(page.get("section-" + name).hidden, false);
      assert.equal(shows(page, name), name !== failing, `${name} without ${failing}`);
      assert.equal(note(page, name), name === failing ? `Couldn't load ${TITLES[name]}.` : "");
      assert.ok(!isWaiting(page, name));
    }
    assert.equal(page.get(failing + "-note-text").getAttribute("role"), "alert");
    assert.equal(banner(page), "");
  }
});

test("trying a section again requests only its data, and keeps the focus", async () => {
  const urls = {
    periods: "gridpoints/DTX/1,1/forecast",
    chart: "gridpoints/DTX/1,1",
    discussion: "products/types/AFD/locations/DTX",
  };
  for (const name of NAMES) {
    const page = await openWith({ failing: [name] });
    const before = page.requestCount();
    const retry = page.get(name + "-note-retry");
    retry.focus();
    retry.fire("click");
    retry.fire("click");
    assert.deepEqual(page.requests().slice(before), [urls[name]]);
    assert.equal(note(page, name), "Trying again…");
    assert.equal(retry.getAttribute("aria-disabled"), "true");
    assert.ok(!retry.hidden && !retry.disabled);

    await answerSection(page, name, false);
    assert.equal(note(page, name), `Couldn't load ${TITLES[name]}.`);
    assert.equal(retry.getAttribute("aria-disabled"), null);
    assert.ok(page.document.activeElement === retry);

    retry.fire("click");
    await answerSection(page, name);
    assert.equal(note(page, name), "");
    assert.ok(shows(page, name));
    assert.ok(page.document.activeElement === page.get(name + "-heading"));
  }
});

test("loading a section doesn't take the focus from elsewhere", async () => {
  const page = await openWith({ failing: ["chart"] });
  page.get("period-strip").focus();
  page.returnAfter(1);
  await answerSection(page, "chart");
  assert.ok(page.document.activeElement === page.get("period-strip"));
});

test("when every section fails, one error can retry the whole load", async () => {
  const page = await openWith({ failing: NAMES });
  assert.equal(banner(page), "Couldn't load the forecast.");
  assert.ok(NAMES.every((name) => page.get("section-" + name).hidden));
  const retry = page.get("status-banner-retry");
  retry.focus();
  retry.fire("click");
  retry.fire("click");
  assert.deepEqual(page.requests(), ["api/points.php?lat=42.279&lon=-83.7838"]);
  assert.equal(banner(page), "Loading forecast…");
  assert.ok(!retry.hidden, "it still has the focus");
  await page.answer("points.php", points("DTX", "Ann Arbor"));
  assert.equal(banner(page), "");
  assert.ok(page.document.activeElement === page.get("btn-change-location"));
  for (const name of NAMES) await answerSection(page, name);
  assert.ok(NAMES.every((name) => shows(page, name)));
});

test("the focus moves to the page's error when it replaces a section's", async () => {
  const page = openPage({ hasModules: true });
  await page.answer("points.php", points("DTX", "Ann Arbor"));
  await answerSection(page, "chart", false);
  const retry = page.get("section-chart").appendChild(page.get("chart-note-retry"));
  retry.focus();
  await answerSection(page, "periods", false);
  await answerSection(page, "discussion", false);
  assert.equal(banner(page), "Couldn't load the forecast.");
  assert.ok(page.document.activeElement === page.get("status-banner-retry"));
});

test("a section that fails to refresh keeps its content, and says from when it is", async () => {
  for (const failing of NAMES) {
    const page = await openWith();
    page.returnAfter(30);
    await page.answer("points.php", points("DTX", "Ann Arbor"));
    for (const name of NAMES) await answerSection(page, name, name !== failing);
    for (const name of NAMES) {
      assert.ok(shows(page, name), name);
      const expected = name === failing ? "Couldn't update. Last updated 10:00 AM." : "";
      assert.equal(note(page, name), expected);
    }
    assert.equal(banner(page), "");
  }
});

test("content from another day says which", async () => {
  const page = await openWith();
  page.returnAfter(24 * 60);
  await page.answer("points.php", points("DTX", "Ann Arbor"));
  await answerSection(page, "discussion", false);
  assert.equal(note(page, "discussion"), "Couldn't update. Last updated Tue, Dec 29, 10:00 AM.");
});

test("charts without new data to plot keep the old ones", async () => {
  const page = await openWith();
  page.returnAfter(30);
  await page.answer("points.php", points("DTX", "Ann Arbor"));
  await page.answerExactly("gridpoints/DTX/1,1", { properties: {} });
  assert.ok(shows(page, "chart"));
  assert.equal(note(page, "chart"), "Couldn't update. Last updated 10:00 AM.");
  page.get("hour-slider").value = "2";
  page.get("hour-slider").fire("input");
  assert.match(page.get("hour-when").textContent, /5 PM$/);
});

test("a refresh that fails altogether keeps everything, until one section loads", async () => {
  for (const isLocationFound of [false, true]) {
    const page = await openWith();
    page.returnAfter(30);
    if (isLocationFound) {
      await page.answer("points.php", points("DTX", "Ann Arbor"));
      for (const name of NAMES) await answerSection(page, name, false);
    } else {
      await page.answer("points.php", DOWN, false);
    }
    assert.equal(banner(page), "Couldn't update the forecast.");
    assert.ok(!page.get("status-banner-retry").hidden);
    for (const name of NAMES) {
      assert.ok(shows(page, name), name);
      assert.equal(note(page, name), "Couldn't update. Last updated 10:00 AM.");
    }
    page.get("chart-note-retry").fire("click");
    await answerSection(page, "chart");
    assert.equal(banner(page), "");
    assert.equal(note(page, "chart"), "");
  }
});

test("coming back within 10 minutes retries only the sections that failed", async () => {
  const page = await openWith({ failing: ["chart", "discussion"] });
  await answerNoStation(page);
  page.returnAfter(1);
  assert.deepEqual(page.requests().sort(), [
    "gridpoints/DTX/1,1",
    "products/types/AFD/locations/DTX",
  ]);
  await answerSection(page, "chart");
  await answerSection(page, "discussion");
  page.returnAfter(1);
  assert.equal(page.requestCount(), 0);
});

test("after a failed load, coming back shows every section, with the discussion", async () => {
  const page = openPage({ hasModules: true });
  await page.answer("points.php", DOWN, false);
  assert.equal(banner(page), "NWS request failed");
  page.returnAfter(1);
  await page.answer("points.php", points("DTX", "Ann Arbor"));
  for (const name of NAMES) await answerSection(page, name);
  assert.ok(NAMES.every((name) => shows(page, name)));
  assert.equal(banner(page), "");
});

test("records load without the elevation if the charts fail, but wait to find out", async () => {
  const page = openPage({ hasModules: true });
  await page.answer("points.php", points("DTX", "Ann Arbor"));
  await answerSection(page, "periods");
  await answerSection(page, "discussion");
  assert.ok(shows(page, "periods"));
  assert.ok(isLoadingRecords(page));
  assert.equal(page.requestCount(), 1);
  await answerSection(page, "chart", false);
  await answerStation(page, ANN_ARBOR);
  await answerRecords(page);
  assert.equal(source(page), FROM_ANN_ARBOR);
});

test("choosing a location while one loads replaces it, and shows nothing from the first", async () => {
  const page = openPage({ hasModules: true });
  page.get("btn-change-location").fire("click");
  page.submit("60601");
  await page.answer("points.php", points("DTX", "Ann Arbor"));
  assert.equal(page.get("location-summary").textContent, "");
  assert.equal(page.get("location-dialog").open, true);
  page.submit("80202");
  await page.answer("zip=60601", { lat: 41.88, lon: -87.62 });
  assert.equal(page.requestCount(), 1);
  await page.answer("zip=80202", { lat: 39.74, lon: -104.99 });
  await page.answer("lat=39.74", points("BOU", "Denver"));
  assert.equal(page.get("location-summary").textContent, "Denver");
  assert.equal(page.get("location-dialog").open, false);
  assert.match(page.saved("better-weather-location"), /80202/);
});

test("the location is saved and the dialog closes once it is found, even if all then fails", async () => {
  const page = await openWith();
  page.get("btn-change-location").fire("click");
  page.submit("60601");
  await page.answer("geocode.php", { lat: 41.88, lon: -87.62 });
  assert.equal(page.get("location-dialog").open, true);
  assert.equal(page.get("location-summary").textContent, "");
  assert.equal(page.document.title, "Better Weather — NWS forecast");
  await page.answer("lat=41.88", points("LOT", "Chicago"));
  assert.equal(page.get("location-dialog").open, false);
  assert.match(page.saved("better-weather-location"), /60601/);
  for (const name of NAMES) await answerSection(page, name, false, "LOT");
  assert.equal(banner(page), "Couldn't load the forecast.");
  assert.equal(page.get("location-summary").textContent, "Chicago");
});

test("a location that can't be found leaves the dialog open and the saved location", async () => {
  const page = await openWith();
  const saved = page.saved("better-weather-location");
  page.get("btn-change-location").fire("click");
  page.submit("60601");
  await page.answer("geocode.php", { error: "No match for that ZIP code" }, false);
  assert.equal(page.get("location-dialog").open, true);
  assert.equal(statusText(page, "dialog-status"), "No match for that ZIP code");
  assert.ok(NAMES.every((name) => shows(page, name)));

  page.submit("60601");
  await page.answer("geocode.php", { lat: 41.88, lon: -87.62 });
  await page.answer("lat=41.88", { error: "No forecast for this location" }, false);
  assert.equal(page.get("location-dialog").open, true);
  assert.equal(statusText(page, "dialog-status"), "No forecast for this location");
  assert.equal(page.saved("better-weather-location"), saved);
  /* Without the last location's forecast */
  assert.ok(NAMES.every((name) => page.get("section-" + name).hidden));
  assert.equal(page.get("location-summary").textContent, "");
  await page.closeDialog();
  assert.equal(banner(page), "No forecast for this location");
  assert.ok(!page.get("status-banner-retry").hidden);
});

test("a location without any forecast isn't accepted", async () => {
  const page = openPage({ hasModules: true });
  await page.answer("points.php", { properties: { cwa: "DTX" } });
  assert.equal(banner(page), "The weather service has no forecast for this location.");
  assert.equal(page.requestCount(), 0);
});

test("the dialog stays open if it was opened while a location loads", async () => {
  const page = openPage({ hasModules: true });
  page.get("btn-change-location").fire("click");
  await page.answer("points.php", points("DTX", "Ann Arbor"));
  assert.equal(page.get("location-dialog").open, true);
  assert.equal(statusText(page, "dialog-status"), "");
});

test("a mistake in the form doesn't hide that the forecast failed", async () => {
  const page = await openWith({ failing: NAMES });
  page.get("btn-change-location").fire("click");
  page.submit("12");
  await page.closeDialog();
  assert.equal(banner(page), "Couldn't load the forecast.");
});

/** A page whose saved location failed to load, with the dialog open. */
async function openFailed() {
  const page = openPage({ hasModules: true });
  await page.answer("points.php", DOWN, false);
  page.get("btn-change-location").fire("click");
  return page;
}
const CHICAGO_IS_AT = { lat: 41.88, lon: -87.62 };

test("retrying the last location during a lookup leaves the dialog to the lookup", async () => {
  const page = await openFailed();
  page.submit("60601");
  page.returnAfter(1);
  assert.equal(page.get("input-zip").value, "60601");
  await page.answer("geocode.php", CHICAGO_IS_AT);
  await page.answer("lat=41.88", points("LOT", "Chicago"));
  assert.equal(page.get("location-dialog").open, false);
  assert.equal(page.get("location-summary").textContent, "Chicago");
});

test("a retry that finds the location closes the dialog with its error", async () => {
  const page = await openFailed();
  page.submit("60601");
  await page.answer("geocode.php", CHICAGO_IS_AT);
  await page.answer("lat=41.88", DOWN, false);
  assert.equal(statusText(page, "dialog-status"), "NWS request failed");
  page.returnAfter(1);
  assert.equal(statusText(page, "dialog-status"), "Loading forecast…");
  await page.answer("lat=41.88", points("LOT", "Chicago"));
  assert.equal(page.get("location-dialog").open, false);
  assert.equal(statusText(page, "dialog-status"), "");
});

test("a failed forecast can still be tried again after a mistake or failed lookup", async () => {
  const mistake = openPage({ hasModules: true });
  await mistake.answer("points.php", DOWN, false);
  mistake.submit("12");
  assert.equal(banner(mistake), "Enter a valid 5-digit U.S. ZIP code. NWS request failed");
  assert.ok(!mistake.get("status-banner-retry").hidden);

  const lookup = await openFailed();
  lookup.submit("00000");
  await lookup.closeDialog();
  assert.equal(banner(lookup), "Looking up location…");
  await lookup.answer("geocode.php", { error: "No match for that ZIP code" }, false);
  assert.equal(banner(lookup), "No match for that ZIP code. NWS request failed");
  lookup.get("status-banner-retry").fire("click");
  assert.equal(lookup.requestCount(), 1);
  assert.equal(banner(lookup), "Loading forecast…");
});

test("opening the dialog again during a lookup shows the lookup there", async () => {
  const page = await openWith();
  page.get("btn-change-location").fire("click");
  page.submit("00000");
  await page.closeDialog();
  assert.equal(banner(page), "Looking up location…");
  page.get("btn-change-location").fire("click");
  assert.equal(banner(page), "");
  assert.equal(statusText(page, "dialog-status"), "Looking up location…");
  await page.answer("geocode.php", { error: "No match" }, false);
  assert.equal(statusText(page, "dialog-status"), "No match");
  await page.closeDialog();
  assert.equal(banner(page), "");
});

test("a reply with nothing to show is a failure", async () => {
  const page = openPage({ hasModules: true });
  await page.answer("points.php", points("DTX", "Ann Arbor"));
  await page.answer("DTX/1,1/forecast", { properties: { periods: [] } });
  assert.equal(note(page, "periods"), "Couldn't load At a glance.");
  await page.answer("locations/DTX", list("a"));
  await page.answer("products/a", { issuingOffice: "DTX" });
  assert.equal(note(page, "discussion"), "Couldn't load the forecast discussion.");
});

test("a station chosen without the elevation isn't saved", async () => {
  const page = await openWith({ failing: ["chart"] });
  await answerStation(page, ANN_ARBOR);
  await answerRecords(page);
  assert.equal(source(page), FROM_ANN_ARBOR);
  assert.equal(page.saved("better-weather-records"), undefined);
});

test("closing and opening the dialog quickly during a lookup keeps it waiting", async () => {
  const page = await openWith();
  page.get("btn-change-location").fire("click");
  page.submit("60601");
  page.get("btn-close-location").fire("click");
  page.get("btn-change-location").fire("click");
  await page.answer("geocode.php", CHICAGO_IS_AT);
  await page.answer("lat=41.88", points("LOT", "Chicago"));
  assert.equal(page.get("location-dialog").open, false);
});

test("the radar follows the location, and stays through a refresh", async () => {
  const page = openPage({ hasModules: true });
  const found = points("DTX", "Ann Arbor");
  found.properties.timeZone = "America/Detroit";
  await page.answer("points.php", found);
  const annArbor = { lat: 42.279, lon: -83.7838, timeZone: "America/Detroit" };
  const calls = () => JSON.parse(JSON.stringify(page.radarCalls));
  assert.deepEqual(calls(), [null, annArbor]);
  for (const name of NAMES) await answerSection(page, name);
  page.returnAfter(20);
  await page.answer("points.php", found);
  assert.deepEqual(calls(), [null, annArbor, annArbor]);
  page.submit("60601");
  await page.answer("geocode.php", { lat: 41.88, lon: -87.62 });
  assert.equal(calls().at(-1), null);
  await page.answer("points.php", points("LOT", "Chicago"));
  assert.equal(calls().at(-1).lat, 41.88);
});

test("the radar shows even if every forecast fails", async () => {
  const page = await openWith({ failing: NAMES });
  assert.equal(page.radarCalls.at(-1).lat, 42.279);
});

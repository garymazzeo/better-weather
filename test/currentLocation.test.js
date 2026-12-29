"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const window = {};
const source = fs.readFileSync(path.join(__dirname, "..", "js", "currentLocation.js"), "utf8");
vm.runInNewContext(source, {
  window,
  AbortController,
  /* Looked up on each call, so that a test can replace them */
  setTimeout: (...args) => setTimeout(...args),
  clearTimeout: (...args) => clearTimeout(...args),
});
const { create } = window.BetterWeatherLocation;

const settle = () => new Promise((resolve) => setImmediate(resolve));
const ANN_ARBOR = { lat: 42.279, lon: -83.7838, zip: "48104", city: "", state: "" };

/** Gets its data from a made-up address, and notes what it showed. */
function section(name, log, extra) {
  return {
    get: (request, load) => request(`${name}/${load.points.id}`),
    start: () => {},
    show: (data) => void log.push(`${name}: ${data}`),
    fail: (err) => void log.push(`no ${name}: ${err.message}`),
    ...extra,
  };
}

/**
 * The module without a page. Requests ignore being canceled, as one does whose reply is
 * already on its way, so the tests can answer them late.
 */
function open({ sections = () => [], saved = ANN_ARBOR, onFound = () => {} } = {}) {
  const log = [];
  const pending = [];
  const positions = [];
  const clock = { now: 1e12 };
  const stored = { value: saved && JSON.stringify(saved) };
  const made = sections(log);
  const locations = create({
    fetch: (url, options) =>
      new Promise((resolve, reject) => {
        pending.push({
          url: decodeURIComponent(url),
          options,
          reject,
          answer: (data, ok = true) => resolve({ ok, json: () => Promise.resolve(data) }),
        });
      }),
    geolocation: { getCurrentPosition: (found, failed) => positions.push({ found, failed }) },
    storage: { getItem: () => stored.value, setItem: (key, value) => (stored.value = value) },
    now: () => clock.now,
    sections: made,
    onStart: (load) => log.push(`${load.isRefresh ? "refresh" : "load"} ${load.location.lat}`),
    onFound: (load) => {
      onFound();
      log.push(`found ${load.points.id}`);
    },
    onFail: (err) => log.push(`failed: ${err ? err.message : "every section"}`),
    onFinish: () => log.push("finished"),
  });
  locations.openSaved();
  return {
    locations,
    sections: made,
    log,
    positions,
    pending,
    wait: (minutes) => (clock.now += minutes * 60000),
    saved: () => JSON.parse(stored.value),
    find(part) {
      const found = pending.find(({ url }) => url.includes(part));
      assert.ok(found, `no request for ${part}`);
      return found;
    },
    async answer(part, data, ok) {
      const request = this.find(part);
      pending.splice(pending.indexOf(request), 1);
      request.answer(data, ok);
      await settle();
    },
  };
}

const oneSection = (log) => [section("sky", log)];

test("loads the saved location, shows its sections and saves it", async () => {
  const page = open({ sections: oneSection });
  await page.answer("points.php?lat=42.279&lon=-83.7838", { id: "DTX" });
  await page.answer("sky/DTX", "clear");
  assert.deepEqual(page.log, ["load 42.279", "found DTX", "sky: clear", "finished"]);
  assert.deepEqual(page.saved(), ANN_ARBOR);
});

const CHICAGO = { lat: 41.88, lon: -87.62 };
const DENVER = { lat: 39.74, lon: -104.99 };
const notExpected = (err) => assert.fail(err);

/** Everything the log says after the given entry. */
const after = (log, entry) => log.slice(log.lastIndexOf(entry) + 1);

function orders(items) {
  if (items.length < 2) return [items];
  return items.flatMap((item, i) =>
    orders([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [item, ...rest])
  );
}

test("whatever order replies arrive in, only the new location's are shown", async () => {
  const replies = ["sky/DTX", "wind/DTX", "sky/LOT", "wind/LOT"];
  for (const order of orders(replies)) {
    for (const oldOnesFail of [false, true]) {
      const page = open({ sections: (log) => [section("sky", log), section("wind", log)] });
      await page.answer("points.php", { id: "DTX" });
      page.locations.choose({ zip: "60601" }, notExpected);
      await page.answer("geocode.php?zip=60601", CHICAGO);
      await page.answer("points.php", { id: "LOT" });
      for (const reply of order) {
        await page.answer(reply, reply, !(oldOnesFail && reply.includes("DTX")));
      }
      const name = order.join();
      const expected = order.filter((reply) => reply.includes("LOT"));
      assert.deepEqual(
        after(page.log, "found LOT"),
        [...expected.map((reply) => `${reply.split("/")[0]}: ${reply}`), "finished"],
        name
      );
      assert.equal(page.saved().zip, "60601", name);
    }
  }
});

test("a late reply about the last location itself is ignored", async () => {
  for (const ok of [true, false]) {
    const page = open({ sections: oneSection });
    page.locations.choose({ zip: "60601" }, notExpected);
    await page.answer("geocode.php", CHICAGO);
    await page.answer("lat=42.279", { id: "DTX" }, ok);
    await page.answer("lat=41.88", { id: "LOT" });
    assert.deepEqual(page.log, ["load 42.279", "load 41.88", "found LOT"]);
  }
});

test("of several lookups, only the latest counts, in any order", async () => {
  for (const order of orders(["60601", "80202"])) {
    for (const ok of [true, false]) {
      const page = open({ saved: null });
      page.locations.choose({ zip: "60601" }, notExpected);
      page.locations.choose({ zip: "80202" }, notExpected);
      for (const zip of order) {
        await page.answer(`zip=${zip}`, zip === "80202" ? DENVER : CHICAGO, ok || zip === "80202");
      }
      assert.deepEqual(page.log, ["load 39.74"]);
    }
  }
});

test("a visitor's position that arrives after another choice is ignored", async () => {
  for (const settlePosition of [
    ({ found }) => found({ coords: { latitude: 41.88, longitude: -87.62 } }),
    ({ failed }) => failed(new Error("Timeout")),
  ]) {
    const page = open({ saved: null });
    page.locations.chooseCurrentPosition(notExpected);
    page.locations.choose({ city: "Denver", state: "CO" }, notExpected);
    settlePosition(page.positions[0]);
    await settle();
    await page.answer("geocode.php?city=Denver&state=CO", DENVER);
    assert.deepEqual(page.log, ["load 39.74"]);
  }
});

test("the visitor's position is loaded and saved, without a ZIP code or city", async () => {
  const page = open({ sections: oneSection });
  page.locations.chooseCurrentPosition(notExpected);
  page.positions[0].found({ coords: { latitude: 41.880049, longitude: -87.62 } });
  await settle();
  await page.answer("lat=41.88&", { id: "LOT" });
  await page.answer("sky/LOT", "cloudy");
  assert.deepEqual(page.saved(), { ...CHICAGO, zip: "", city: "", state: "" });
});

test("choosing a new location cancels the last one's requests", async () => {
  const page = open({ sections: (log) => [section("sky", log), section("wind", log)] });
  await page.answer("points.php", { id: "DTX" });
  const old = ["sky/DTX", "wind/DTX"].map((url) => page.find(url).options.signal);
  page.locations.choose({ zip: "60601" }, notExpected);
  assert.ok(old.every((signal) => !signal.aborted), "the lookup may still fail");
  await page.answer("geocode.php", CHICAGO);
  assert.ok(old.every((signal) => signal.aborted));
  assert.ok(!page.find("lat=41.88").options.signal.aborted);
});

test("a lookup that fails leaves the current location loading, and saved", async () => {
  const page = open({ sections: oneSection });
  await page.answer("points.php", { id: "DTX" });
  const errors = [];
  page.locations.choose({ zip: "00000" }, (err) => errors.push(err.message));
  await page.answer("geocode.php", { error: "No match for that ZIP code" }, false);
  await page.answer("sky/DTX", "clear");
  assert.deepEqual(errors, ["No match for that ZIP code"]);
  assert.deepEqual(page.log.slice(-2), ["sky: clear", "finished"]);
  assert.deepEqual(page.saved(), ANN_ARBOR);
});

test("a new section needs no check for outdated replies, and can ask for more later", async () => {
  let showMap;
  let mapsAsked = 0;
  const radar = (log) => ({
    get: (request, load) => request(`radar/${load.points.id}`),
    start: () => {},
    show(data, load) {
      log.push(`radar: ${data}`);
      /* As when the visitor scrolls to it */
      showMap = () =>
        load.getMore({
          get: (request) => (mapsAsked++, request(`map/${load.points.id}`)),
          show: (map) => log.push(`map: ${map}`),
          fail: (err) => log.push(`no map: ${err.message}`),
        });
    },
    fail: (err) => log.push(`no radar: ${err.message}`),
  });
  const page = open({ sections: (log) => [section("sky", log), radar(log)] });
  await page.answer("points.php", { id: "DTX" });
  await page.answer("sky/DTX", "clear");
  await page.answer("radar/DTX", "rain");
  assert.deepEqual(page.log.slice(-2), ["radar: rain", "finished"]);

  showMap();
  await page.answer("map/DTX", "Michigan");
  assert.equal(page.log.at(-1), "map: Michigan");
  showMap();
  await page.answer("map/DTX", { error: "Unavailable" }, false);
  assert.equal(page.log.at(-1), "no map: Unavailable");

  const showOldMap = showMap;
  showMap();
  showMap();
  page.locations.choose({ zip: "60601" }, notExpected);
  await page.answer("geocode.php", CHICAGO);
  assert.ok(page.find("map/DTX").options.signal.aborted);
  await page.answer("map/DTX", "Michigan");
  await page.answer("map/DTX", { error: "Unavailable" }, false);
  showOldMap();
  assert.equal(mapsAsked, 4, "an outdated section can't ask for more");
  assert.equal(page.log.at(-1), "load 41.88");
});

test("a section that makes several requests stops when it is outdated", async () => {
  const steps = [];
  const page = open({
    sections: (log) => [
      section("records", log, {
        get: (request) =>
          request("stations").then((station) => {
            steps.push(station);
            return request("records");
          }),
      }),
    ],
  });
  await page.answer("points.php", { id: "DTX" });
  page.locations.choose({ zip: "60601" }, notExpected);
  await page.answer("geocode.php", CHICAGO);
  await page.answer("stations", "Campus");
  assert.deepEqual(steps, []);
});

test("a request that takes too long fails without stopping the others", async () => {
  const page = open({
    sections: (log) => [
      section("sky", log),
      section("slow", log, {
        get: (request) => request("slow", {}, 5),
        fail: (err) => log.push(`slow failed: ${err.message}`),
      }),
    ],
  });
  await page.answer("points.php", { id: "DTX" });
  const { options, reject } = page.find("slow");
  options.signal.addEventListener("abort", () => reject(options.signal.reason));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(page.log.at(-1), "slow failed: The request took too long");
  assert.ok(!page.find("sky").options.signal.aborted);
});

const twoSections = (log) => [section("sky", log), section("wind", log)];

/** A page with a first load whose sections were answered: true if they loaded. */
async function openTwo(sky, wind) {
  const page = open({ sections: twoSections });
  await page.answer("points.php", { id: "DTX" });
  await page.answer("sky/DTX", sky ? "clear" : { error: "Down" }, sky);
  await page.answer("wind/DTX", wind ? "calm" : { error: "Down" }, wind);
  return page;
}
const urls = (page) => page.pending.map(({ url }) => url);

test("a section that fails doesn't stop the others, or fail the load", async () => {
  const page = await openTwo(false, true);
  assert.deepEqual(after(page.log, "found DTX"), ["no sky: Down", "wind: calm", "finished"]);
});

test("the load fails once every section has", async () => {
  const page = await openTwo(false, false);
  assert.deepEqual(after(page.log, "found DTX"), [
    "no sky: Down",
    "no wind: Down",
    "failed: every section",
    "finished",
  ]);
});

test("a section that can't show its data has failed", async () => {
  const page = open({
    sections: (log) => [
      section("sky", log, {
        show: () => {
          throw new Error("Nothing to plot");
        },
      }),
      section("wind", log),
    ],
  });
  await page.answer("points.php", { id: "DTX" });
  await page.answer("sky/DTX", "clear");
  assert.equal(page.log.at(-1), "no sky: Nothing to plot");
  await page.answer("wind/DTX", "calm");
  page.locations.refreshIfNeeded();
  assert.deepEqual(urls(page), ["sky/DTX"]);
});

test("a location is saved once it is found, even if every section then fails", async () => {
  const page = open({ sections: twoSections });
  page.locations.choose({ zip: "60601" }, notExpected);
  await page.answer("geocode.php", CHICAGO);
  assert.deepEqual(page.saved(), ANN_ARBOR);
  await page.answer("lat=41.88", { id: "LOT" });
  assert.equal(page.saved().zip, "60601");
});

test("a location that isn't found isn't saved, or one that onFound rejects", async () => {
  for (const ok of [false, true]) {
    const page = open({
      sections: oneSection,
      onFound: () => {
        throw new Error("No forecast here");
      },
    });
    page.locations.choose({ zip: "60601" }, notExpected);
    await page.answer("geocode.php", CHICAGO);
    await page.answer("lat=41.88", { error: "Down" }, ok);
    assert.deepEqual(page.log.slice(-2), [`failed: ${ok ? "No forecast here" : "Down"}`, "finished"]);
    assert.deepEqual(page.saved(), ANN_ARBOR);
  }
});

test("a section can be tried again by itself", async () => {
  const page = await openTwo(false, true);
  page.locations.retrySection(page.sections[0]);
  page.locations.retrySection(page.sections[0]);
  assert.deepEqual(urls(page), ["sky/DTX"], "once, though asked twice");
  await page.answer("sky/DTX", { error: "Still down" }, false);
  assert.equal(page.log.at(-1), "no sky: Still down");
  page.locations.retrySection(page.sections[0]);
  await page.answer("sky/DTX", "clear");
  assert.equal(page.log.at(-1), "sky: clear");
});

test("trying a section again while the others load still ends the load", async () => {
  const page = open({ sections: twoSections });
  await page.answer("points.php", { id: "DTX" });
  await page.answer("sky/DTX", { error: "Down" }, false);
  page.locations.retrySection(page.sections[0]);
  await page.answer("wind/DTX", { error: "Down" }, false);
  assert.equal(page.log.at(-1), "no wind: Down");
  await page.answer("sky/DTX", { error: "Down" }, false);
  assert.deepEqual(page.log.slice(-2), ["failed: every section", "finished"]);
});

test("coming back tries only the failed sections again, until they load", async () => {
  const page = await openTwo(false, true);
  page.locations.refreshIfNeeded();
  page.locations.refreshIfNeeded();
  assert.deepEqual(urls(page), ["sky/DTX"]);
  await page.answer("sky/DTX", "clear");
  page.locations.refreshIfNeeded();
  assert.equal(page.pending.length, 0);
});

test("coming back tries a failed section again while another is still loading", async () => {
  const page = open({ sections: twoSections });
  await page.answer("points.php", { id: "DTX" });
  await page.answer("sky/DTX", { error: "Down" }, false);
  page.locations.refreshIfNeeded();
  assert.deepEqual(urls(page), ["wind/DTX", "sky/DTX"]);
});

test("trying a failed load again is another first load, since nothing is shown", async () => {
  const page = await openTwo(false, false);
  page.locations.retry();
  page.locations.retry();
  assert.equal(page.log.at(-1), "load 42.279");
  assert.equal(page.pending.length, 1);
});

test("sections know when they last updated, and a new location starts over", async () => {
  const times = [];
  const page = open({
    sections: (log) => [
      section("sky", log, { fail: (err, load) => times.push(load.updatedAt) }),
      section("wind", log),
    ],
  });
  const start = 1e12;
  await page.answer("points.php", { id: "DTX" });
  page.wait(1);
  await page.answer("sky/DTX", "clear");
  await page.answer("wind/DTX", "calm");
  page.wait(20);
  page.locations.refreshIfNeeded();
  await page.answer("points.php", { id: "DTX" });
  await page.answer("sky/DTX", { error: "Down" }, false);
  page.locations.choose({ zip: "60601" }, notExpected);
  await page.answer("geocode.php", CHICAGO);
  await page.answer("points.php", { id: "LOT" });
  await page.answer("sky/LOT", { error: "Down" }, false);
  assert.deepEqual(times, [start + 60000, null]);
});

test("a refresh that can't find the location fails every section, which can be tried again", async () => {
  const page = await openTwo(true, true);
  page.wait(10);
  page.locations.refreshIfNeeded();
  await page.answer("points.php", { error: "Down" }, false);
  assert.deepEqual(after(page.log, "refresh 42.279"), [
    "no sky: Down",
    "no wind: Down",
    "failed: Down",
    "finished",
  ]);
  page.locations.retrySection(page.sections[0]);
  await page.answer("sky/DTX", "clear");
  assert.equal(page.log.at(-1), "sky: clear");
  page.locations.refreshIfNeeded();
  assert.deepEqual(urls(page), ["wind/DTX"], "only the one that still needs it");
});

test("trying a refresh that failed again keeps what is shown", async () => {
  const page = await openTwo(true, true);
  page.wait(10);
  page.locations.refreshIfNeeded();
  await page.answer("points.php", { error: "Down" }, false);
  page.locations.retry();
  assert.equal(page.log.at(-1), "refresh 42.279");
});

test("a location still loading shows nothing while another is looked up", async () => {
  const page = open({ sections: twoSections });
  page.locations.choose({ zip: "60601" }, notExpected);
  await page.answer("points.php", { id: "DTX" });
  assert.deepEqual(page.log, ["load 42.279"]);
  assert.deepEqual(page.saved(), ANN_ARBOR);
  await page.answer("geocode.php", CHICAGO);
  assert.deepEqual(page.log, ["load 42.279", "load 41.88"]);
});

test("a location still loading goes on once the lookup of another fails", async () => {
  const page = open({ sections: twoSections });
  const errors = [];
  page.locations.choose({ zip: "00000" }, (err) => errors.push(err.message));
  await page.answer("points.php", { id: "DTX" });
  await page.answer("geocode.php", { error: "No match" }, false);
  assert.deepEqual(errors, ["No match"]);
  assert.deepEqual(page.log, ["load 42.279", "found DTX"]);
});

test("a location still loading doesn't wait forever for a lookup, such as an ignored prompt", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const page = open({ sections: twoSections });
  page.locations.chooseCurrentPosition(notExpected);
  await page.answer("points.php", { id: "DTX" });
  assert.equal(page.log.at(-1), "load 42.279");
  t.mock.timers.tick(15000);
  await settle();
  assert.equal(page.log.at(-1), "found DTX");
});

test("refreshes the current location only once its forecast is 10 minutes old", async () => {
  const page = open({ sections: oneSection });
  page.wait(30);
  page.locations.refreshIfNeeded();
  assert.equal(page.pending.length, 1, "not while it is loading");
  await page.answer("points.php", { id: "DTX" });
  await page.answer("sky/DTX", "clear");

  /* The load began 30 minutes ago */
  page.locations.refreshIfNeeded();
  assert.equal(page.log.at(-1), "refresh 42.279");
  await page.answer("points.php", { id: "DTX" });
  await page.answer("sky/DTX", "cloudy");
  page.wait(9);
  page.locations.refreshIfNeeded();
  assert.equal(page.log.at(-1), "finished");
  page.wait(1);
  page.locations.refreshIfNeeded();
  assert.equal(page.log.at(-1), "refresh 42.279");
});

test("loads at once after a failure", async () => {
  const page = open();
  await page.answer("points.php", { error: "Down" }, false);
  page.locations.refreshIfNeeded();
  assert.equal(page.log.at(-1), "load 42.279");
});

test("a new location replaces a refresh of the last one", async () => {
  const page = open({ sections: oneSection });
  await page.answer("points.php", { id: "DTX" });
  await page.answer("sky/DTX", "clear");
  page.wait(10);
  page.locations.choose({ zip: "60601" }, notExpected);
  page.locations.refreshIfNeeded();
  await page.answer("geocode.php", CHICAGO);
  await page.answer("lat=42.279", { id: "DTX" });
  assert.equal(page.log.at(-1), "load 41.88");
});

test("without a readable saved location, nothing loads or refreshes", () => {
  for (const saved of [null, "oops", {}, { lat: "north", lon: 1 }]) {
    const page = open({ saved });
    page.locations.refreshIfNeeded();
    assert.deepEqual(page.log, []);
  }
});

/** A section that asks for more as soon as it shows. */
const withMore = (log) => [
  section("sky", log, {
    show(data, load) {
      log.push(`sky: ${data}`);
      load.getMore({
        get: (request) => request("records"),
        show: (records) => log.push(`records: ${records}`),
        fail: (err) => log.push(`no records: ${err.message}`),
      });
    },
  }),
];

test("a refresh that fails doesn't stop what a section is still getting", async () => {
  for (const failing of ["points.php", "sky/DTX"]) {
    const page = open({ sections: withMore });
    await page.answer("points.php", { id: "DTX" });
    await page.answer("sky/DTX", "clear");
    page.wait(10);
    page.locations.refreshIfNeeded();
    if (failing !== "points.php") await page.answer("points.php", { id: "DTX" });
    await page.answer(failing, { error: "Down" }, false);
    const reason = failing === "points.php" ? "Down" : "every section";
    assert.deepEqual(page.log.slice(-2), [`failed: ${reason}`, "finished"]);
    await page.answer("records", "1901");
    assert.equal(page.log.at(-1), "records: 1901");
  }
});

test("a section that a refresh has updated ignores its earlier replies", async () => {
  const page = open({ sections: withMore });
  await page.answer("points.php", { id: "DTX" });
  await page.answer("sky/DTX", "clear");
  page.wait(10);
  page.locations.refreshIfNeeded();
  await page.answer("points.php", { id: "DTX" });
  await page.answer("sky/DTX", "cloudy");
  assert.ok(page.find("records").options.signal.aborted);
  await page.answer("records", "old");
  assert.equal(page.log.at(-1), "finished");
  await page.answer("records", "new");
  assert.equal(page.log.at(-1), "records: new");
});

test("a new location cancels requests from before a failed refresh too", async () => {
  const page = open({ sections: withMore });
  await page.answer("points.php", { id: "DTX" });
  await page.answer("sky/DTX", "clear");
  page.wait(10);
  page.locations.refreshIfNeeded();
  await page.answer("points.php", { error: "Down" }, false);
  page.locations.choose({ zip: "60601" }, notExpected);
  await page.answer("geocode.php", CHICAGO);
  await page.answer("records", "1901");
  assert.equal(page.log.at(-1), "load 41.88");
});

test("coming back requests again only what failed, if it asks for that", async () => {
  const part = (name, log, extra) => ({
    get: (request) => request(name),
    show: (data) => log.push(`${name}: ${data}`),
    fail: (err) => log.push(`no ${name}: ${err.message}`),
    ...extra,
  });
  const sections = (log) => [
    section("sky", log, {
      show(data, load) {
        log.push(`sky: ${data}`);
        load.getMore(part("records", log, { retryOnReturn: true }));
        load.getMore(part("map", log));
      },
    }),
  ];
  const page = open({ sections });
  await page.answer("points.php", { id: "DTX" });
  await page.answer("sky/DTX", "clear");
  page.locations.refreshIfNeeded();
  assert.equal(page.pending.length, 2, "not while they load");
  await page.answer("map", { error: "Down" }, false);

  for (let i = 0; i < 2; i++) {
    await page.answer("records", { error: "Down" }, false);
    assert.equal(page.log.at(-1), "no records: Down");
    page.locations.refreshIfNeeded();
    page.locations.refreshIfNeeded();
    assert.deepEqual(page.pending.map(({ url }) => url), ["records"]);
  }
  await page.answer("records", "1901");
  assert.equal(page.log.at(-1), "records: 1901");
  page.locations.refreshIfNeeded();
  assert.equal(page.pending.length, 0, "not once it worked");
});

test("what failed for the last location isn't requested again for a new one", async () => {
  const sections = (log) => [
    section("sky", log, {
      show(data, load) {
        load.getMore({
          retryOnReturn: true,
          get: (request) => request(`records/${load.points.id}`),
          show: () => {},
          fail: () => {},
        });
      },
    }),
  ];
  const page = open({ sections });
  await page.answer("points.php", { id: "DTX" });
  await page.answer("sky/DTX", "clear");
  await page.answer("records/DTX", { error: "Down" }, false);
  page.locations.choose({ zip: "60601" }, notExpected);
  await page.answer("geocode.php", CHICAGO);
  await page.answer("points.php", { id: "LOT" });
  await page.answer("sky/LOT", "cloudy");
  await page.answer("records/LOT", "1901");
  page.locations.refreshIfNeeded();
  assert.equal(page.pending.length, 0);
});

"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const window = {};
const source = fs.readFileSync(path.join(__dirname, "..", "js", "currentLocation.js"), "utf8");
vm.runInNewContext(source, { window, AbortController, setTimeout, clearTimeout });
const { create } = window.BetterWeatherLocation;

const settle = () => new Promise((resolve) => setImmediate(resolve));
const ANN_ARBOR = { lat: 42.279, lon: -83.7838, zip: "48104", city: "", state: "" };

/** Gets its data from a made-up address, and notes what it showed. */
function section(name, log, extra) {
  return {
    get: (request, load) => request(`${name}/${load.points.id}`),
    show: (data) => void log.push(`${name}: ${data}`),
    ...extra,
  };
}

/**
 * The module without a page. Requests ignore being canceled, as one does whose reply is
 * already on its way, so the tests can answer them late.
 */
function open({ sections = () => [], saved = ANN_ARBOR } = {}) {
  const log = [];
  const pending = [];
  const positions = [];
  const clock = { now: 1e12 };
  const stored = { value: saved && JSON.stringify(saved) };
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
    sections: sections(log),
    onStart: (load) => log.push(`${load.isRefresh ? "refresh" : "load"} ${load.location.lat}`),
    onFound: (load) => log.push(`found ${load.points.id}`),
    onFail: (err) => log.push(`failed: ${err.message}`),
    onFinish: () => log.push("finished"),
  });
  locations.openSaved();
  return {
    locations,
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
  assert.deepEqual(page.log.slice(-2), ["finished", "radar: rain"]);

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

test("a section with its own fail doesn't fail the load, and one without does", async () => {
  const page = open({
    sections: (log) => [
      section("sky", log),
      section("text", log, { fail: (err) => log.push(`no text: ${err.message}`) }),
    ],
  });
  await page.answer("points.php", { id: "DTX" });
  await page.answer("text/DTX", { error: "Unavailable" }, false);
  assert.equal(page.log.at(-1), "no text: Unavailable");
  await page.answer("sky/DTX", { error: "Down" }, false);
  assert.deepEqual(page.log.slice(-2), ["failed: Down", "finished"]);
});

test("a location that fails to load isn't saved", async () => {
  const page = open({ sections: oneSection });
  page.locations.choose({ zip: "60601" }, notExpected);
  await page.answer("geocode.php", CHICAGO);
  await page.answer("lat=41.88", { error: "Down" }, false);
  assert.deepEqual(page.log.slice(-2), ["failed: Down", "finished"]);
  assert.deepEqual(page.saved(), ANN_ARBOR);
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

test("refreshes at once after a failure, or a section that couldn't show everything", async () => {
  const failed = open();
  await failed.answer("points.php", { error: "Down" }, false);
  failed.locations.refreshIfNeeded();
  assert.equal(failed.log.at(-1), "refresh 42.279");

  const partial = open({ sections: (log) => [section("sky", log, { show: () => false })] });
  await partial.answer("points.php", { id: "DTX" });
  await partial.answer("sky/DTX", "clear");
  partial.locations.refreshIfNeeded();
  assert.equal(partial.log.at(-1), "refresh 42.279");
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
    assert.deepEqual(page.log.slice(-2), ["failed: Down", "finished"]);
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

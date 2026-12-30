"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { element } = require("./helpers/page.js");
Object.assign(globalThis, require("../js/radarImages.js"), require("../js/radarStyle.js"));
/* A wait that a test doesn't need doesn't hold up the end of the tests */
const realSetTimeout = setTimeout;
globalThis.setTimeout = (...args) => realSetTimeout(...args).unref();
const realSetInterval = setInterval;
globalThis.setInterval = (...args) => realSetInterval(...args).unref();
globalThis.document = { activeElement: null };
require("../js/radar.js");
const { create } = globalThis.BetterWeatherRadar;

const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
const START = Date.parse("2026-12-25T18:00:00Z");
const minutes = (n) => new Date(START + n * 60000).toISOString();
const listOf = (...times) => `<Dimension name="time" units="ISO8601">${times.join()}</Dimension>`;
/** An hour of images, 5 minutes apart, ending some minutes after START */
const hourUntil = (end) => listOf(...Array.from({ length: 13 }, (_, i) => minutes(end - 60 + i * 5)));

const SACRAMENTO = { lat: 38.58, lon: -121.49, timeZone: "America/Los_Angeles" };
const HONOLULU = { lat: 21.31, lon: -157.86, timeZone: "Pacific/Honolulu" };

/** Stands in for the map: images load when a test says so, or at once. */
class FakeMap {
  constructor(options, isSlow) {
    Object.assign(this, options, { isSlow, isRemoved: false, shown: null, waiting: [] });
    this.states = new Map();
  }
  load(time) {
    if (!this.states.has(time)) this.states.set(time, this.isSlow ? "loading" : "loaded");
  }
  finish(time, state = "loaded") {
    this.states.set(time, state);
    if (state === "failed") this.onImageError();
    this.waiting.filter((each) => each.time === time).forEach((each) => each.resolve());
  }
  show(time) {
    this.shown = time;
  }
  keepOnly(times) {
    for (const time of this.states.keys()) if (!times.includes(time)) this.states.delete(time);
  }
  isReady(time) {
    return ["loaded", "failed"].includes(this.states.get(time));
  }
  whenReady(time) {
    return new Promise((resolve) => {
      if (this.isReady(time)) resolve();
      else this.waiting.push({ time, resolve });
    });
  }
  hasFailed(time) {
    return this.states.get(time) === "failed";
  }
  updateSigns() {}
  hasImages() {
    return [...this.states.values()].includes("loaded");
  }
  setStyle(style) {
    this.style = style;
  }
  remove() {
    this.isRemoved = true;
  }
}

/**
 * The radar section on a page. NWS has an hour of images, until a test changes it.
 * @param {object} [options]
 * @param {boolean} [options.isNear] - whether the section is close to being on screen
 * @param {boolean} [options.isSlow] - images wait for map.finish
 */
function open({ isNear = true, isSlow = false } = {}) {
  const elements = {};
  const get = (id) => (elements[id] ??= element({ focused: null }));
  const requests = [];
  const maps = [];
  const observers = [];
  const page = {
    get,
    requests,
    maps,
    times: hourUntil(0),
    style: { sources: {}, layers: [] },
    isDark: false,
    now: START,
    canLoadMap: true,
    mapLoads: 0,
    get map() {
      return maps.at(-1);
    },
    /** Scroll to the section */
    async comeNear() {
      isNear = true;
      observers.forEach((observer) => observer.report());
      await settle();
    },
    async show(location) {
      radar.show(location);
      await settle();
    },
    clear: () => radar.clear(),
    async press(id) {
      get(id).fire("click");
      await settle();
    },
    async slide(value) {
      get("radar-slider").value = String(value);
      get("radar-slider").fire("input");
      await settle();
    },
    clock: () => get("radar-time").textContent.replaceAll("\u202f", " "),
    note: () => (get("radar-note").hidden ? "" : get("radar-note-text").textContent),
    hasFailed: () => get("section-radar").classList.contains("radar--failed"),
  };
  const radar = create({
    $: get,
    now: () => page.now,
    fetch: (url) => {
      requests.push(url);
      const answer = url.includes("GetCapabilities") ? page.times : page.style;
      if (answer === null) return Promise.reject(new Error("Down"));
      if (answer === "wait") return new Promise(() => {});
      return Promise.resolve({ ok: true, text: async () => answer, json: async () => answer });
    },
    loadMap: async () => {
      page.mapLoads++;
      if (!page.canLoadMap) throw new Error("No map");
      return (options) => {
        const map = new FakeMap(options, isSlow);
        maps.push(map);
        return map;
      };
    },
    isDark: () => page.isDark,
    onThemeChange: (callback) => (page.changeTheme = callback),
    IntersectionObserver: class {
      constructor(callback) {
        this.report = () => callback([{ isIntersecting: isNear }], this);
        observers.push(this);
      }
      observe() {
        this.report();
      }
      unobserve() {}
      disconnect() {}
    },
  });
  return page;
}

test("it opens on the latest image, with its time at the location", async () => {
  const page = open();
  assert.equal(page.get("section-radar").hidden, true);
  await page.show(SACRAMENTO);
  assert.equal(page.get("section-radar").hidden, false);
  assert.equal(page.map.shown, minutes(0));
  assert.equal(page.clock(), "10:00 AM PST");
  assert.equal(page.get("radar-play").getAttribute("aria-label"), "Play the past hour");
  /* No past images yet */
  assert.deepEqual([...page.map.states.keys()], [minutes(0)]);
  await page.show(HONOLULU);
  assert.equal(page.clock(), "8:00 AM HST");
});

test("an image from another day says which", async () => {
  const page = open();
  page.times = listOf(minutes(-24 * 60));
  await page.show(SACRAMENTO);
  assert.equal(page.clock(), "Thu, 10:00 AM PST");
});

test("nothing is requested until the section is close to being on screen", async () => {
  const page = open({ isNear: false });
  await page.show(SACRAMENTO);
  assert.equal(page.requests.length + page.mapLoads, 0);
  assert.equal(page.get("section-radar").hidden, false);
  await page.comeNear();
  assert.equal(page.map.shown, minutes(0));
  const count = page.requests.length;
  await page.comeNear();
  assert.equal(page.requests.length, count);
});

test("the slider shows an image from the past hour", async () => {
  const page = open();
  await page.show(SACRAMENTO);
  const slider = page.get("radar-slider");
  assert.equal(slider.max, "12");
  assert.equal(slider.value, "12");
  assert.match(slider.getAttribute("aria-valuetext"), /10:00.AM PST, latest$/);
  await page.slide(5);
  assert.equal(page.map.shown, minutes(-35));
  assert.equal(page.clock(), "9:25 AM PST");
  assert.match(slider.getAttribute("aria-valuetext"), /9:25.AM PST, 35 minutes earlier$/);
  assert.equal(page.map.states.size, 13);
});

test("play goes through the past hour and starts over, until paused", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const page = open();
  await page.show(SACRAMENTO);
  await page.press("radar-play");
  assert.equal(page.get("radar-play").getAttribute("aria-label"), "Pause");
  const seen = [page.map.shown];
  for (let i = 0; i < 13; i++) {
    t.mock.timers.tick(2000);
    await settle();
    seen.push(page.map.shown);
  }
  const hour = Array.from({ length: 13 }, (_, i) => minutes(-60 + i * 5));
  assert.deepEqual(seen, [...hour, minutes(-60)]);
  await page.press("radar-play");
  assert.equal(page.get("radar-play").getAttribute("aria-label"), "Play the past hour");
  t.mock.timers.tick(5000);
  await settle();
  assert.equal(page.map.shown, minutes(-60));
});

test("play waits for images that are still loading", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const page = open({ isSlow: true });
  await page.show(SACRAMENTO);
  page.map.finish(minutes(0));
  await page.press("radar-play");
  t.mock.timers.tick(5000);
  await settle();
  assert.equal(page.map.shown, minutes(0));
  page.map.finish(minutes(-60));
  await settle();
  assert.equal(page.map.shown, minutes(-60));
});

test("moving the slider stops playing", async () => {
  const page = open();
  await page.show(SACRAMENTO);
  await page.press("radar-play");
  await page.slide(3);
  assert.equal(page.get("radar-play").getAttribute("aria-label"), "Play the past hour");
  assert.equal(page.map.shown, minutes(-45));
});

test("a single image has nothing to play", async () => {
  const page = open();
  page.times = listOf(minutes(0));
  await page.show(SACRAMENTO);
  assert.equal(page.get("radar-play").disabled, true);
  assert.equal(page.get("radar-slider").disabled, true);
});

test("a new location replaces the map, and shows its latest image", async () => {
  const page = open();
  await page.show(SACRAMENTO);
  await page.slide(2);
  const first = page.map;
  page.clear();
  assert.equal(first.isRemoved, true);
  assert.equal(page.get("section-radar").hidden, true);
  assert.equal(page.clock(), "");
  await page.show(HONOLULU);
  assert.equal(page.map.location, HONOLULU);
  assert.equal(page.map.shown, minutes(0));
  assert.match(page.map.tileUrl(minutes(0)), /hawaii_bref_qcd/);
});

test("a late answer for the last location is dropped", async () => {
  const page = open();
  page.show(SACRAMENTO);
  page.clear();
  await page.show(HONOLULU);
  assert.equal(page.maps.length, 1);
  assert.equal(page.map.location, HONOLULU);
});

test("a refresh gets the latest image without another map", async () => {
  const page = open({ isSlow: true });
  await page.show(SACRAMENTO);
  page.map.finish(minutes(0));
  await settle();
  page.times = hourUntil(10);
  await page.show({ ...SACRAMENTO });
  /* The old image and time stay until the new image can replace them */
  assert.equal(page.map.shown, minutes(0));
  assert.equal(page.clock(), "10:00 AM PST");
  page.map.finish(minutes(10));
  await settle();
  assert.equal(page.maps.length, 1);
  assert.equal(page.map.shown, minutes(10));
  assert.equal(page.clock(), "10:10 AM PST");
});

test("a refresh leaves someone who is looking at an earlier image there", async () => {
  const page = open();
  await page.show(SACRAMENTO);
  await page.slide(6);
  page.times = hourUntil(10);
  await page.show(SACRAMENTO);
  assert.equal(page.map.shown, minutes(-30));
  assert.equal(page.get("radar-slider").value, "4");
});

test("a refresh that fails keeps the radar, and says so", async () => {
  const page = open();
  await page.show(SACRAMENTO);
  page.times = null;
  await page.show(SACRAMENTO);
  assert.equal(page.map.shown, minutes(0));
  assert.equal(page.hasFailed(), false);
  assert.match(page.note(), /^Couldn't update the radar/);
  page.times = hourUntil(10);
  await page.show(SACRAMENTO);
  assert.equal(page.note(), "");
  assert.equal(page.map.shown, minutes(10));
});

for (const [name, breakIt] of Object.entries({
  "the list of times": (page) => (page.times = null),
  "an empty list of times": (page) => (page.times = listOf()),
  "the map code": (page) => (page.canLoadMap = false),
})) {
  test(`without ${name} the section says so, until a refresh works`, async () => {
    const page = open();
    breakIt(page);
    await page.show(SACRAMENTO);
    assert.equal(page.hasFailed(), true);
    assert.equal(page.note(), "Couldn't load the radar.");
    page.times = hourUntil(0);
    page.canLoadMap = true;
    await page.show(SACRAMENTO);
    assert.equal(page.hasFailed(), false);
    assert.equal(page.note(), "");
    assert.equal(page.map.shown, minutes(0));
  });
}

test("images that all fail are a failure, but one is only a gap", async () => {
  const page = open({ isSlow: true });
  await page.show(SACRAMENTO);
  page.map.finish(minutes(0), "failed");
  await settle();
  assert.equal(page.hasFailed(), true);
  assert.equal(page.map.isRemoved, true);

  const other = open({ isSlow: true });
  await other.show(SACRAMENTO);
  other.map.finish(minutes(0));
  await other.slide(3);
  other.map.finish(minutes(-45), "failed");
  await settle();
  assert.equal(other.hasFailed(), false);
  assert.match(other.note(), /^Some radar images/);
});

test("a location without radar coverage says so and requests nothing", async () => {
  const page = open();
  await page.show({ lat: -14.28, lon: -170.7, timeZone: "Pacific/Pago_Pago" });
  assert.equal(page.requests.length, 0);
  assert.equal(page.note(), "This location has no radar coverage.");
});

test("without the base map the radar still shows", async () => {
  const page = open();
  page.style = null;
  await page.show(SACRAMENTO);
  assert.equal(page.map.shown, minutes(0));
  assert.deepEqual(page.map.style.layers.map((layer) => layer.id), ["background"]);
  assert.equal(page.note(), "");
});

test("a slow base map doesn't hold up the radar", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const page = open();
  page.style = "wait";
  await page.show(SACRAMENTO);
  assert.equal(page.map, undefined);
  t.mock.timers.tick(5000);
  await settle();
  assert.equal(page.map.shown, minutes(0));
});

test("the map follows the theme", async () => {
  const page = open();
  await page.show(SACRAMENTO);
  page.isDark = true;
  page.changeTheme();
  await settle();
  assert.equal(page.maps.length, 1);
  assert.match(page.requests.at(-1), /styles\/dark$/);
  assert.equal(page.map.style.layers[0]?.id, "over-shore");
});

test("the legend opens and closes with its button", async () => {
  const page = open();
  page.get("radar-legend").hidden = true;
  await page.press("radar-legend-button");
  assert.equal(page.get("radar-legend").hidden, false);
  assert.equal(page.get("radar-legend-button").getAttribute("aria-expanded"), "true");
  await page.press("radar-legend-button");
  assert.equal(page.get("radar-legend").hidden, true);
  assert.equal(page.get("radar-legend-button").getAttribute("aria-expanded"), "false");
});

test("the map credits fold away after 5 seconds and open again", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const page = open();
  const isOpen = () => page.get("radar-credits-button").getAttribute("aria-expanded") === "true";
  await page.show(SACRAMENTO);
  t.mock.timers.tick(4900);
  assert.equal(isOpen(), true);
  t.mock.timers.tick(200);
  await settle();
  assert.equal(isOpen(), false);
  await page.press("radar-credits-button");
  assert.equal(isOpen(), true);
  t.mock.timers.tick(10000);
  await settle();
  assert.equal(isOpen(), true);
  page.map.onDrag();
  assert.equal(isOpen(), false);
});

test("the map code's address has the version that is stored with the project", () => {
  const read = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8");
  const installed = JSON.parse(read("package-lock.json")).packages["node_modules/maplibre-gl"].version;
  assert.equal(read("js/radarMap.js").match(/VERSION = "([^"]+)"/)[1], installed);
  assert.ok(read("js/vendor/maplibre-gl.js").slice(0, 300).includes(`/v${installed}/`));
});

test("a tab left open gets new images, before NWS removes the old ones", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const page = open();
  await page.show(SACRAMENTO);
  const count = page.requests.length;
  page.now += 5 * 60000;
  t.mock.timers.tick(60000);
  await settle();
  assert.equal(page.requests.length, count);
  page.now += 6 * 60000;
  page.times = hourUntil(10);
  t.mock.timers.tick(60000);
  await settle();
  assert.equal(page.map.shown, minutes(10));
  assert.equal(page.maps.length, 1);
});

test("the slider changes the time on the map only with its image", async () => {
  const page = open({ isSlow: true });
  await page.show(SACRAMENTO);
  assert.equal(page.clock(), "Loading…");
  page.map.finish(minutes(0));
  await settle();
  assert.equal(page.clock(), "10:00 AM PST");
  await page.slide(5);
  assert.equal(page.map.shown, minutes(0));
  assert.equal(page.clock(), "10:00 AM PST");
  assert.match(page.get("radar-slider").getAttribute("aria-valuetext"), /^9:25/);
  page.map.finish(minutes(-35));
  await settle();
  assert.equal(page.map.shown, minutes(-35));
  assert.equal(page.clock(), "9:25 AM PST");
});

test("a refresh keeps an earlier image until the one that replaces it has loaded", async () => {
  const page = open({ isSlow: true });
  await page.show(SACRAMENTO);
  page.map.finish(minutes(0));
  await page.slide(6);
  page.map.finish(minutes(-30));
  await settle();
  /* Between the old times, so none of them can be used */
  page.times = hourUntil(12);
  await page.show(SACRAMENTO);
  page.map.finish(minutes(12));
  await settle();
  assert.equal(page.map.shown, minutes(-30));
  assert.ok(page.map.states.has(minutes(-30)));
  page.map.finish(minutes(-28));
  await settle();
  assert.equal(page.map.shown, minutes(-28));
  assert.ok(!page.map.states.has(minutes(-30)));
});

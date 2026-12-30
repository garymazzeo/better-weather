"use strict";

/** A stand-in for the page, to run js/app.js in Node. Not a test itself. */

/* For the times on the page, which are the visitor's */
process.env.TZ = "America/New_York";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const read = (file) => fs.readFileSync(path.join(__dirname, "..", "..", "js", file), "utf8");
const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

/** Stands in for a library: every property and call returns another. */
function stub() {
  return new Proxy(function () {}, {
    get: (target, key) => {
      if (key === Symbol.toPrimitive) return () => "";
      if (key === "length") return 0;
      if (key === "then") return undefined;
      if (!(key in target)) target[key] = stub();
      return target[key];
    },
    apply: () => stub(),
  });
}

/**
 * An element that remembers what is set on it and can fire its listeners.
 * @param {object} page - knows which element has the focus
 */
function element(page) {
  const listeners = {};
  const attributes = {};
  const found = {};
  const classes = new Set();
  const el = {
    hidden: false,
    disabled: false,
    open: false,
    textContent: "",
    value: "",
    clientWidth: 0,
    style: { setProperty() {} },
    children: [],
    parentNode: null,
    classList: {
      add: (name) => classes.add(name),
      remove: (name) => classes.delete(name),
      toggle: (name, isOn) => (isOn ? classes.add(name) : classes.delete(name)),
      contains: (name) => classes.has(name),
    },
    setAttribute: (name, value) => (attributes[name] = String(value)),
    getAttribute: (name) => attributes[name] ?? null,
    removeAttribute: (name) => delete attributes[name],
    addEventListener: (type, fn) => (listeners[type] ??= []).push(fn),
    fire: (type, event) =>
      (listeners[type] || []).forEach((fn) => fn({ preventDefault() {}, currentTarget: el, target: el, ...event })),
    appendChild(child) {
      el.children.push(child);
      child.parentNode = el;
      return child;
    },
    after() {},
    remove() {},
    contains: (other) => other === el || el.children.some((child) => child.contains(other)),
    querySelector: (selector) => (found[selector] ??= el.appendChild(element(page))),
    querySelectorAll: () => [],
    focus: () => (page.focused = el),
    showModal: () => (el.open = true),
    /* As in a browser, the event comes later */
    close() {
      el.open = false;
      setImmediate(() => el.fire("close"));
    },
  };
  /* Setting innerHTML removes what was inside */
  Object.defineProperty(el, "innerHTML", { set: () => (el.children = []) });
  return el;
}

/** Not the theme, which reads styles. */
const MODULES = [
  "gridSeries.js",
  "chartLabels.js",
  "chartPlugins.js",
  "discussionText.js",
  "period.js",
  "periodCard.js",
  "records.js",
];

/** Chart.js, as far as the page uses it. */
class FakeChart {
  constructor() {
    this.chartArea = { top: 0, bottom: 100, height: 100 };
    this.scales = { y: { ticks: [], getPixelForValue: () => 0 } };
  }
  destroy() {}
}

/**
 * Load the page's script. Tests answer its requests in any order.
 * @param {object} [options]
 * @param {boolean} [options.isFirstVisit] - without a saved place
 * @param {boolean} [options.hasModules] - run the page's other scripts too, to show forecasts
 */
function openPage({ isFirstVisit = false, hasModules = false } = {}) {
  const page = { focused: null };
  const clock = { now: Date.parse("2026-12-29T15:00:00Z") };
  const elements = {};
  const get = (id) => (elements[id] ??= element(page));
  const fields = { zip: "input-zip", city: "input-city", state: "input-state" };
  const form = get("form-place");
  form.querySelector = (selector) => get(fields[selector.match(/name="(\w+)"/)[1]]);

  const stored = new Map();
  if (!isFirstVisit) stored.set("better-weather-location", '{"lat":42.279,"lon":-83.7838}');
  /** What the Radar section was told, in order: the location to show, or null to clear it. */
  const radarCalls = [];
  const radar = { show: (location) => radarCalls.push(location), clear: () => radarCalls.push(null) };
  const pending = [];
  const repeating = [];
  const document = Object.assign(element(page), {
    readyState: "complete",
    visibilityState: "visible",
    getElementById: get,
    createElement: () => element(page),
    createElementNS: () => element(page),
  });
  Object.defineProperty(document, "activeElement", { get: () => page.focused });
  const context = vm.createContext({
    window: {},
    console: { warn() {}, error() {} },
    URL,
    Intl,
    document,
    location: { href: "https://example.com/" },
    localStorage: {
      getItem: (key) => stored.get(key) ?? null,
      setItem: (key, value) => void stored.set(key, value),
      removeItem: (key) => void stored.delete(key),
    },
    setInterval: (fn) => repeating.push(fn),
    /* A request that a test leaves unanswered doesn't hold up the end of the tests */
    setTimeout: (...args) => setTimeout(...args).unref(),
    clearTimeout,
    AbortController,
    navigator: {},
    BetterWeatherTheme: stub(),
    BetterWeatherGrid: stub(),
    BetterWeatherRecords: stub(),
    BetterWeatherRadar: { create: () => radar },
    BetterWeatherRadarMap: {},
    BetterWeatherDiscussion: { parseSections: () => [], parse: () => [] },
    fetch: (url) => {
      url = decodeURIComponent(url);
      return new Promise((resolve) => {
        pending.push({
          url,
          answer: (data, ok = true) => resolve({ ok, json: () => Promise.resolve(data) }),
        });
      });
    },
  });
  if (hasModules) {
    context.window = context;
    context.Chart = FakeChart;
    context.SunCalc = stub();
    for (const file of MODULES) vm.runInContext(read(file), context);
  }
  context.now = () => clock.now;
  vm.runInContext("Date.now = now", context);
  vm.runInContext(read("currentLocation.js"), context);
  if (!hasModules) context.BetterWeatherLocation = context.window.BetterWeatherLocation;
  vm.runInContext(read("app.js"), context);

  return {
    get,
    document,
    radarCalls,
    async closeDialog() {
      get("btn-close-location").fire("click");
      await settle();
    },
    /** Come back to the tab after some minutes away. */
    returnAfter(minutes) {
      clock.now += minutes * 60000;
      document.fire("visibilitychange");
    },
    /** Leave the tab open for some minutes. */
    wait(minutes) {
      clock.now += minutes * 60000;
      repeating.forEach((fn) => fn());
    },
    requestCount: () => pending.length,
    /** The unanswered requests, oldest first: for NWS, without its address. */
    requests: () => pending.map(({ url }) => url.replace(/^.*api\.weather\.gov\//, "")),
    /** What the browser saved, or undefined. */
    saved: (key) => stored.get(key),
    /** For an address that others start with. */
    answerExactly(end, data, ok) {
      return this.answer(end, data, ok, (url) => url.endsWith(end));
    },
    async answer(part, data, ok, matches = (url) => url.includes(part)) {
      const index = pending.findIndex(({ url }) => matches(url));
      assert.notEqual(index, -1, `no request for ${part}`);
      pending.splice(index, 1)[0].answer(data, ok);
      await settle();
    },
    /** Fail At a glance. */
    async failForecast(office) {
      await this.answer(`gridpoints/${office}/1,1/forecast`, { error: "Unavailable" }, false);
    },
    submit(zip) {
      get("input-zip").value = zip;
      form.fire("submit");
    },
  };
}

function points(office, city) {
  return {
    properties: {
      cwa: office,
      forecast: `https://api.weather.gov/gridpoints/${office}/1,1/forecast`,
      forecastGridData: `https://api.weather.gov/gridpoints/${office}/1,1`,
      relativeLocation: { properties: { city, state: "" } },
    },
  };
}
const list = (id) => ({ "@graph": [{ id, issuanceTime: "2026-12-29T10:56:00+00:00" }] });

module.exports = { element, openPage, points, list };

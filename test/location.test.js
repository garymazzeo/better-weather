"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "..", "js", "app.js"), "utf8");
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

/** An element that remembers what is set on it and can fire its listeners. */
function element() {
  const listeners = {};
  const attributes = {};
  const el = {
    hidden: false,
    disabled: false,
    open: false,
    textContent: "",
    value: "",
    clientWidth: 0,
    style: {},
    children: [],
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    setAttribute: (name, value) => (attributes[name] = String(value)),
    getAttribute: (name) => attributes[name] ?? null,
    removeAttribute: (name) => delete attributes[name],
    addEventListener: (type, fn) => (listeners[type] ??= []).push(fn),
    fire: (type, event) =>
      (listeners[type] || []).forEach((fn) => fn({ preventDefault() {}, currentTarget: el, target: el, ...event })),
    appendChild: (child) => el.children.push(child),
    querySelector: () => null,
    querySelectorAll: () => [],
    focus() {},
    showModal: () => (el.open = true),
    close() {
      el.open = false;
      el.fire("close");
    },
  };
  return el;
}

/** Load the page's script at a saved place. Tests answer its requests in any order. */
function openPage() {
  const elements = {};
  const get = (id) => (elements[id] ??= element());
  const fields = { zip: "input-zip", city: "input-city", state: "input-state" };
  const form = get("form-place");
  form.querySelector = (selector) => get(fields[selector.match(/name="(\w+)"/)[1]]);
  form.querySelectorAll = () => Object.values(fields).map(get);

  const pending = [];
  const document = Object.assign(element(), {
    readyState: "complete",
    visibilityState: "visible",
    getElementById: get,
    createElement: element,
  });
  const context = vm.createContext({
    window: {},
    console: { warn() {}, error() {} },
    URL,
    Intl,
    document,
    location: { href: "https://example.com/" },
    localStorage: { getItem: () => '{"lat":42.279,"lon":-83.7838}', setItem() {} },
    BetterWeatherTheme: stub(),
    BetterWeatherGrid: stub(),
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
  vm.runInContext(source, context);

  return {
    get,
    document,
    async answer(part, data, ok) {
      const index = pending.findIndex(({ url }) => url.includes(part));
      assert.notEqual(index, -1, `no request for ${part}`);
      pending.splice(index, 1)[0].answer(data, ok);
      await settle();
    },
    /** Finish the forecast, successfully or not, so the page accepts another place. */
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

test("a slow discussion for the last place doesn't replace the new one's", async () => {
  const page = openPage();
  await page.answer("points.php", points("DTX", "Ann Arbor"));
  await page.failForecast("DTX");

  page.submit("60601");
  await page.answer("geocode.php", { lat: 41.88, lon: -87.62 });
  await page.answer("points.php", points("LOT", "Chicago"));
  await page.answer("locations/LOT", list("new"));
  await page.answer("products/new", { issuingOffice: "LOT", productText: "New" });
  assert.match(page.get("discussion-meta").textContent, /^LOT/);

  await page.answer("locations/DTX", list("old"));
  await page.answer("products/old", { issuingOffice: "DTX", productText: "Old" });
  assert.equal(page.get("location-summary").textContent, "Chicago");
  assert.match(page.get("discussion-meta").textContent, /^LOT/);
});

test("a failed discussion for the last place doesn't hide the new one's", async () => {
  const page = openPage();
  await page.answer("points.php", points("DTX", "Ann Arbor"));
  await page.failForecast("DTX");
  page.submit("60601");
  await page.answer("geocode.php", { lat: 41.88, lon: -87.62 });
  await page.answer("points.php", points("LOT", "Chicago"));
  await page.answer("locations/LOT", list("new"));
  await page.answer("products/new", { issuingOffice: "LOT", productText: "New" });

  await page.answer("locations/DTX", { error: "Unavailable" }, false);
  assert.equal(page.get("discussion-meta").hidden, false);
  assert.equal(page.get("discussion-status").textContent, "");
});

test("a refresh that finishes late doesn't replace a new place", async () => {
  const page = openPage();
  await page.answer("points.php", points("DTX", "Ann Arbor"));
  await page.failForecast("DTX");

  page.submit("60601");
  page.document.fire("visibilitychange");
  await page.answer("geocode.php", { lat: 41.88, lon: -87.62 });
  await page.answer("lat=41.88", points("LOT", "Chicago"));
  await page.answer("lat=42.279", points("DTX", "Ann Arbor"));
  assert.equal(page.get("location-summary").textContent, "Chicago");
});

test("a refresh leaves the open location box alone", async () => {
  const page = openPage();
  await page.answer("points.php", points("DTX", "Ann Arbor"));
  await page.failForecast("DTX");

  page.get("btn-change-location").fire("click");
  page.document.fire("visibilitychange");
  assert.equal(page.get("input-zip").disabled, false);

  await page.answer("points.php", points("DTX", "Ann Arbor"));
  /* The first load's grid request is still waiting, so answer both */
  for (let i = 0; i < 2; i++) await page.answer("gridpoints/DTX/1,1", { properties: {} });
  await page.answer("gridpoints/DTX/1,1", { properties: { periods: [] } });
  assert.equal(page.get("location-dialog").open, true);
});

test("errors show in the location box while it is open", async () => {
  const page = openPage();
  await page.answer("points.php", points("DTX", "Ann Arbor"));
  await page.failForecast("DTX");

  page.get("btn-change-location").fire("click");
  page.submit("12");
  assert.equal(page.get("dialog-status").textContent, "Enter a valid 5-digit U.S. ZIP code.");
  assert.equal(page.get("dialog-status").hidden, false);
  assert.equal(page.get("input-zip").getAttribute("aria-invalid"), "true");

  page.submit("00000");
  assert.equal(page.get("input-zip").getAttribute("aria-invalid"), null);
  await page.answer("geocode.php", { error: "No match for that ZIP code" }, false);
  assert.equal(page.get("dialog-status").textContent, "No match for that ZIP code");

  page.get("btn-close-location").fire("click");
  assert.equal(page.get("location-dialog").open, false);
  assert.equal(page.get("dialog-status").textContent, "");
});

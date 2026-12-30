"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.join(__dirname, "..");
const hasPhp = !spawnSync("php", ["-v"]).error;

/** Stands in for any element or library: every property and call returns another. */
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

test("the page never reuses a saved forecast", async () => {
  const requests = [];
  const points = {
    properties: {
      cwa: "DTX",
      forecast: "https://api.weather.gov/gridpoints/DTX/41,29/forecast",
      forecastGridData: "https://api.weather.gov/gridpoints/DTX/41,29",
    },
  };
  const window = {};
  const context = vm.createContext({
    window,
    console,
    URL,
    Intl,
    document: Object.assign(stub(), { readyState: "complete" }),
    location: { href: "https://example.com/better-weather/" },
    localStorage: { getItem: () => '{"lat":42.279,"lon":-83.7838}', setItem() {} },
    BetterWeatherTheme: stub(),
    BetterWeatherRecords: stub(),
    BetterWeatherRadar: stub(),
    BetterWeatherRadarMap: stub(),
    setInterval() {},
    clearTimeout,
    AbortController,
    navigator: {},
    fetch(url, options) {
      requests.push({ url, cache: options && options.cache });
      if (!url.includes("points.php")) return new Promise(() => {});
      return Promise.resolve({ ok: true, json: () => Promise.resolve(points) });
    },
  });
  const run = (file) => vm.runInContext(fs.readFileSync(path.join(root, "js", file), "utf8"), context);
  run("currentLocation.js");
  context.BetterWeatherLocation = window.BetterWeatherLocation;
  run("app.js");
  await new Promise((resolve) => setTimeout(resolve, 20));

  /* The point, its forecast and grid data, and the list of discussions */
  assert.equal(requests.length, 4);
  for (const { url, cache } of requests) assert.equal(cache, "no-store", url);
});

test("forecast responses tell browsers not to keep them", { skip: !hasPhp }, async (t) => {
  const server = spawn("php", ["-S", "127.0.0.1:0", "-t", root]);
  t.after(() => server.kill());
  const address = await new Promise((resolve, reject) => {
    server.on("exit", () => reject(new Error("The PHP server stopped")));
    server.stderr.on("data", (data) => {
      const started = String(data).match(/\((http:\/\/[^)]+)\) started/);
      if (started) resolve(started[1]);
    });
  });

  /* Without parameters, so nothing is requested from NWS */
  for (const file of ["points.php", "nws.php"]) {
    const response = await fetch(`${address}/api/${file}`);
    assert.equal(response.status, 400);
    assert.equal(response.headers.get("cache-control"), "no-store", file);
    /* Apache adds its own caching time to a response that has no Expires */
    assert.ok(Date.parse(response.headers.get("expires")) < Date.now(), file);
  }
});

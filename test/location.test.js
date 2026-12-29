"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { openPage, points, list } = require("./helpers/page.js");

test("a slow discussion for the last place doesn't replace the new one's", async () => {
  const page = openPage();
  await page.answer("points.php", points("DTX", "Ann Arbor"));
  await page.failForecast("DTX");
  await page.answer("locations/DTX", list("old"));

  page.submit("60601");
  await page.answer("geocode.php", { lat: 41.88, lon: -87.62 });
  await page.answer("points.php", points("LOT", "Chicago"));
  await page.answer("locations/LOT", list("new"));
  await page.answer("products/new", { issuingOffice: "LOT", productText: "New" });
  assert.match(page.get("discussion-meta").textContent, /^LOT/);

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
  assert.ok(!page.get("input-zip").readOnly);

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

"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { clearAreas, choosePoint } = require("../js/radarSigns.js").BetterWeatherRadarSigns;

const area = (boxes) => boxes.reduce((sum, [x1, y1, x2, y2]) => sum + (x2 - x1) * (y2 - y1), 0);
const isIn = (boxes, [x, y]) => boxes.some(([x1, y1, x2, y2]) => x > x1 && x < x2 && y > y1 && y < y2);

test("the clear areas of a map leave out what is on top of it", () => {
  const boxes = clearAreas([0, 0, 100, 100], [[0, 0, 40, 20], [30, 80, 70, 120]]);
  assert.equal(area(boxes), 100 * 100 - 40 * 20 - 40 * 20);
  assert.ok(!isIn(boxes, [10, 10]));
  assert.ok(!isIn(boxes, [50, 90]));
  assert.ok(isIn(boxes, [50, 50]));
  assert.ok(isIn(boxes, [90, 90]));
  assert.ok(isIn(boxes, [60, 10]));
});

test("a map with nothing on it, or fully covered", () => {
  assert.deepEqual(clearAreas([0, 0, 10, 10], []), [[0, 0, 10, 10]]);
  assert.deepEqual(clearAreas([0, 0, 10, 10], [[-5, -5, 20, 20]]), []);
});

const ALL = [[0, 0, 100, 100]];
const free = () => true;

test("a sign goes on the road, close to the middle", () => {
  assert.deepEqual(choosePoint([[[0, 50], [100, 50]]], ALL, free), [50, 50]);
});

test("a road whose corners are all off the map still gets a sign", () => {
  const [x, y] = choosePoint([[[-900, 40], [900, 40]]], ALL, free);
  assert.equal(y, 40);
  assert.ok(x > 0 && x < 100);
});

test("a sign avoids names and what is on top of the map", () => {
  const road = [[[0, 50], [100, 50]]];
  const right = choosePoint(road, ALL, ([x]) => x > 70);
  assert.ok(right[0] > 70);
  const left = choosePoint(road, [[0, 0, 30, 100]], free);
  assert.ok(left[0] < 30);
});

test("a sign that can't avoid a name is still shown", () => {
  assert.deepEqual(choosePoint([[[0, 50], [100, 50]]], ALL, () => false), [50, 50]);
});

test("a road that isn't on the map has no sign", () => {
  assert.equal(choosePoint([[[200, 0], [200, 100]]], ALL, free), null);
  assert.equal(choosePoint([], ALL, free), null);
});

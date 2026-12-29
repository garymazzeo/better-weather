"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.join(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const css = read("css/styles.css");

function tokens(block) {
  return Object.fromEntries(
    [...block.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()])
  );
}

const light = tokens(css.match(/^:root \{([\s\S]*?)\n\}/m)[1]);
const darkBlock = css.match(
  /@media \(prefers-color-scheme: dark\) \{\s*:root \{([\s\S]*?)\n  \}/
);
assert.ok(darkBlock, "dark theme block not found in css/styles.css");
const dark = { ...light, ...tokens(darkBlock[1]) };

function luminance(hex) {
  assert.match(hex, /^#[0-9a-f]{6}$/i);
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const series = Object.keys(light).filter((name) => name.startsWith("--series-"));

for (const [name, theme] of Object.entries({ light, dark })) {
  test(`${name}: text has at least 4.5:1 contrast`, () => {
    const pairs = [
      ["--on-accent", "--accent"],
      ["--danger-text", "--danger-bg"],
      ["--text", "--accent-soft"],
    ];
    for (const text of ["--text", "--text-muted", "--text-faint", "--accent"]) {
      for (const surface of ["--bg", "--card", "--night"]) pairs.push([text, surface]);
    }
    for (const [text, surface] of pairs) {
      const ratio = contrast(theme[text], theme[surface]);
      assert.ok(ratio >= 4.5, `${text} on ${surface} is ${ratio.toFixed(2)}`);
    }
  });

  test(`${name}: field outlines have at least 3:1 contrast`, () => {
    const [, outline] = css.match(/\.place-form input \{[^}]*border: 1px solid var\((--[\w-]+)\)/);
    /* The field's own background, and the box it is in */
    for (const surface of ["--bg", "--card"]) {
      const ratio = contrast(theme[outline], theme[surface]);
      assert.ok(ratio >= 3, `${outline} on ${surface} is ${ratio.toFixed(2)}`);
    }
  });

  test(`${name}: series colors, also used for number labels, have at least 4.5:1`, () => {
    assert.ok(series.length > 0);
    for (const line of series) {
      for (const surface of ["--card", "--night"]) {
        const ratio = contrast(theme[line], theme[surface]);
        assert.ok(ratio >= 4.5, `${line} on ${surface} is ${ratio.toFixed(2)}`);
      }
    }
  });
}

test("every custom property used by the page and charts is defined", () => {
  const known = new Set([...Object.keys(light), "--chart-plot-width", "--plot-height", "--strip-room", "--level"]);
  const app = read("js/app.js");
  const names = [
    ...app.matchAll(/lineSeries\(\s*"[^"]+",\s*[^"]+?,\s*"([\w-]+)"/g),
    ...app.matchAll(/\bcolorName: "([\w-]+)"/g),
  ].map((m) => "--series-" + m[1]);
  assert.deepEqual([...new Set(names)].sort(), [...series].sort());
  const used = [
    ...[...css.matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]),
    ...[...(app + read("js/chartPlugins.js")).matchAll(/"(--[\w-]*\w)"/g)].map((m) => m[1]),
    ...names,
  ];
  assert.deepEqual([...new Set(used)].filter((name) => !known.has(name)), []);
});

test("colors are re-read before change callbacks run", () => {
  let value = " #ffffff";
  let fire;
  const window = {
    document: { documentElement: {} },
    getComputedStyle: () => ({ getPropertyValue: () => value }),
    matchMedia: () => ({ addEventListener: (_type, fn) => (fire = fn) }),
  };
  vm.runInNewContext(read("js/theme.js"), { window });
  const theme = window.BetterWeatherTheme;

  assert.equal(theme.color("--card"), "#ffffff");
  let seen;
  theme.onChange(() => (seen = theme.color("--card")));
  value = " #18222d";
  fire();
  assert.equal(seen, "#18222d");
});

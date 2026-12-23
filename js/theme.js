/**
 * Theme colors for canvas drawing. The values live in css/styles.css as custom
 * properties, which follow prefers-color-scheme; this reads the active ones.
 */
(function (global) {
  "use strict";

  var cache = {};

  /** Active value of a custom property, e.g. color("--card"). */
  function color(name) {
    if (!cache[name]) {
      cache[name] = global
        .getComputedStyle(global.document.documentElement)
        .getPropertyValue(name)
        .trim();
    }
    return cache[name];
  }

  /** Run callback after the system switches between light and dark. */
  function onChange(callback) {
    global.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", function () {
      cache = {};
      callback();
    });
  }

  global.BetterWeatherTheme = { color: color, onChange: onChange };
})(typeof window !== "undefined" ? window : this);

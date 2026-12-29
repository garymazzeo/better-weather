/**
 * What the forecast says about a period itself. No page access.
 */
(function (global) {
  "use strict";

  /**
   * Whether a period is a night. The weather service sometimes leaves this out, and
   * then the name decides, such as "Tonight" or "Wednesday Night".
   * @param {object} period - from the NWS forecast
   */
  function isNight(period) {
    if (typeof period.isDaytime === "boolean") return !period.isDaytime;
    return /night/i.test(period.name || "");
  }

  global.BetterWeatherPeriod = { isNight };
})(typeof window !== "undefined" ? window : globalThis);

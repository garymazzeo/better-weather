/**
 * Which weather icon a forecast period gets. No page access.
 */
(function (global) {
  "use strict";

  /**
   * Uses the short forecast, which the card shows beside the icon. The detailed one
   * mentions things too minor for the icon, such as a light wind on a sunny day.
   * @param {object} period - from the NWS forecast
   * @returns {string} icon name
   */
  function classify(period) {
    const text = (period.shortForecast || period.detailedForecast || "").toLowerCase();
    const isNight = period.isDaytime === false;
    const temp = typeof period.temperature === "number" ? period.temperature : null;
    const isCelsius = (period.temperatureUnit || "F").toUpperCase() === "C";
    const tempF = temp != null && isCelsius ? (temp * 9) / 5 + 32 : temp;

    if (/thunder|tstm|lightning/.test(text)) return "thunder";
    if (/blizzard|heavy snow/.test(text)) return "snow";
    if (/freezing rain|ice pellets|sleet|wintry mix|mixed precip/.test(text)) return "mix";
    if (/snow|flurries/.test(text)) return "snow";
    if (/drizzle/.test(text)) return "drizzle";
    if (/shower|rain|precip|wet/.test(text)) return "rain";
    if (/fog|mist/.test(text)) return "fog";
    if (/wind|breezy|blustery|blowing/.test(text)) return "wind";
    if (/partly|some sun|few clouds|(in|de)creasing clouds/.test(text)) {
      return isNight ? "partlyNight" : "partly";
    }
    if (/cloudy|overcast/.test(text)) return "cloudy";
    if (/clear|sunny|fair/.test(text)) return isNight ? "clearNight" : "clear";
    if (/cold|frigid/.test(text) || (tempF != null && tempF < 28)) return "cold";
    if (/hot|heat/.test(text) || (tempF != null && tempF > 88)) return "hot";
    return "default";
  }

  global.BetterWeatherPeriodIcon = { classify };
})(typeof window !== "undefined" ? window : globalThis);

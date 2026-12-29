/**
 * What each period card says and shows, and the line about the source below the
 * cards. No page access: the page only draws the result.
 * Uses BetterWeatherPeriod to tell days from nights.
 */
(function (global) {
  "use strict";

  /** Degrees from the record that count as near it. */
  const NEAR_DEGREES = 3;

  function isFahrenheit(period) {
    return (period.temperatureUnit || "F").toUpperCase() === "F";
  }

  /**
   * Uses the forecast text on the card, which is the short one if there is one. The
   * detailed one mentions things too minor for the icon, such as a light wind on a
   * sunny day.
   */
  function iconName(period, forecast, isNight) {
    const text = forecast.toLowerCase();
    const temp = typeof period.temperature === "number" ? period.temperature : null;
    const tempF = temp != null && !isFahrenheit(period) ? (temp * 9) / 5 + 32 : temp;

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

  /** Without the F, which the chart heading gives. */
  function temperatureText(period) {
    if (typeof period.temperature !== "number") return "—";
    return period.temperature + "°" + (isFahrenheit(period) ? "" : period.temperatureUnit);
  }

  /** Such as {text: "Near record high 61° (2015)", isNear: true}. */
  function recordLine(period, record, isNight) {
    if (!record || typeof period.temperature !== "number" || !isFahrenheit(period)) {
      return { text: "", isNear: false };
    }
    const kind = isNight ? "low" : "high";
    /* Degrees left before the forecast reaches the record */
    const margin = (record.value - period.temperature) * (isNight ? -1 : 1);
    let start = "Record " + kind;
    if (margin < 0) start = (isNight ? "Below" : "Above") + " record " + kind;
    else if (margin === 0) start = "Ties record " + kind;
    else if (margin <= NEAR_DEGREES) start = "Near record " + kind;
    return {
      text: start + " " + record.value + "° (" + record.year + ")",
      isNear: margin <= NEAR_DEGREES,
    };
  }

  /**
   * Everything on one card. Works before the records arrive, and again once they do.
   * @param {object} period - from the NWS forecast
   * @param {{value: number, year: string}|null} [record] - the high for a day, or the
   *   low for a night, from BetterWeatherRecords.find
   * @returns {{name: string, icon: string, isNight: boolean, temperature: string,
   *   forecast: string, record: string, isNearRecord: boolean}}
   *   The texts are empty where there is nothing to say.
   */
  function describe(period, record) {
    const isNight = global.BetterWeatherPeriod.isNight(period);
    const forecast = period.shortForecast || period.detailedForecast || "";
    const line = recordLine(period, record, isNight);
    return {
      name: period.name || "Period",
      icon: iconName(period, forecast, isNight),
      isNight,
      temperature: temperatureText(period),
      forecast,
      record: line.text,
      isNearRecord: line.isNear,
    };
  }

  /**
   * Where the records come from, such as "Records from Chelsea, 2 miles away · since 1901".
   * @param {object} station - from BetterWeatherRecords.stationFacts
   */
  function describeSource(station) {
    const name = station.name
      .toLowerCase()
      .replace(/\b[a-z]/g, function (letter) {
        return letter.toUpperCase();
      })
      .replace(/ Of /g, " of ");
    const miles = Math.max(1, Math.round(station.miles));
    return (
      "Records from " + name + ", " + miles + (miles === 1 ? " mile" : " miles") + " away" +
      (station.isOfficial ? " (nearest official NWS climate site)" : "") +
      " · since " + station.since
    );
  }

  global.BetterWeatherPeriodCard = { describe, describeSource };
})(typeof window !== "undefined" ? window : globalThis);

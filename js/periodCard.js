/**
 * What each period card says and shows, and the line about the source below the
 * cards. No page access: the page only draws the result.
 * Uses BetterWeatherPeriod to tell days from nights.
 */
(function (global) {
  "use strict";

  /** Degrees from the record, or from the average, that count as near it. */
  const NEAR_DEGREES = 3;

  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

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

  /**
   * The date for a card whose name doesn't say how near it is, such as "Wednesday" or
   * "New Year's Day". Read from the text of the start time, which is already in the
   * location's time zone.
   * @returns {{text: string, iso: string}|null} such as {text: "Jan 6", iso: "2027-01-06"}
   */
  function dateOf(period) {
    if (/^(today|tonight|overnight|this |rest of|late )/i.test(period.name || "")) return null;
    const found = /^\d{4}-(\d\d)-(\d\d)/.exec(period.startTime || "");
    return found && { text: MONTHS[found[1] - 1] + " " + Number(found[2]), iso: found[0] };
  }

  /** Without the F, which the chart heading gives. */
  function temperatureText(period) {
    if (typeof period.temperature !== "number") return "—";
    return period.temperature + "°" + (isFahrenheit(period) ? "" : period.temperatureUnit);
  }

  /** Such as {text: "Near record high 61° (2015)", isNear: true}. */
  function recordLine(temperature, record, isNight) {
    const kind = isNight ? "low" : "high";
    /* Degrees left before the forecast reaches the record */
    const margin = (record.value - temperature) * (isNight ? -1 : 1);
    let start = "Record " + kind;
    if (margin < 0) start = (isNight ? "Below" : "Above") + " record " + kind;
    else if (margin === 0) start = "Ties record " + kind;
    else if (margin <= NEAR_DEGREES) start = "Near record " + kind;
    return {
      text: start + " " + record.value + "° (" + record.year + ")",
      isNear: margin <= NEAR_DEGREES,
    };
  }

  /** Such as "6° above average". */
  function averageText(temperature, average) {
    const difference = temperature - average;
    if (Math.abs(difference) <= NEAR_DEGREES) return "Near average";
    return Math.abs(difference) + "° " + (difference > 0 ? "above" : "below") + " average";
  }

  /**
   * The line at the bottom of a card: the record if the forecast is near it or there is
   * no average, or else how the forecast compares with the average.
   * @returns {{text: string, isNearRecord: boolean}}
   */
  function comparisonLine(period, facts, isNight) {
    const temperature = period.temperature;
    if (!facts || typeof temperature !== "number" || !isFahrenheit(period)) {
      return { text: "", isNearRecord: false };
    }
    const record = facts.record
      ? recordLine(temperature, facts.record, isNight)
      : { text: "", isNear: false };
    if (record.isNear || facts.average === null) {
      return { text: record.text, isNearRecord: record.isNear };
    }
    return { text: averageText(temperature, facts.average), isNearRecord: false };
  }

  /**
   * Everything on one card. Works before the records and averages arrive, and again once
   * they do.
   * @param {object} period - from the NWS forecast
   * @param {{record: {value: number, year: string}|null, average: number|null}|null} [facts]
   *   the highs for a day, or the lows for a night, from BetterWeatherRecords.find
   * @returns {{name: string, date: {text: string, iso: string}|null, icon: string, isNight: boolean, temperature: string,
   *   forecast: string, comparison: string, isNearRecord: boolean}}
   *   The texts are empty where there is nothing to say.
   */
  function describe(period, facts) {
    const isNight = global.BetterWeatherPeriod.isNight(period);
    const forecast = period.shortForecast || period.detailedForecast || "";
    const line = comparisonLine(period, facts, isNight);
    return {
      name: period.name || "Period",
      date: dateOf(period),
      icon: iconName(period, forecast, isNight),
      isNight,
      temperature: temperatureText(period),
      forecast,
      comparison: line.text,
      isNearRecord: line.isNearRecord,
    };
  }

  /**
   * Where the records and averages come from, such as "Records from Chelsea, 2 miles
   * away · since 1901".
   * @param {object} station - from BetterWeatherRecords.stationFacts
   * @param {boolean} hasAverages - whether any of the cards has an average
   */
  function describeSource(station, hasAverages) {
    const name = station.name
      .toLowerCase()
      .replace(/\b[a-z]/g, function (letter) {
        return letter.toUpperCase();
      })
      .replace(/ Of /g, " of ");
    const miles = Math.max(1, Math.round(station.miles));
    const from =
      "from " + name + ", " + miles + (miles === 1 ? " mile" : " miles") + " away" +
      (station.isOfficial ? " (nearest official NWS climate site)" : "");
    if (hasAverages) {
      return "Averages (1991–2020) and records (since " + station.since + ") " + from;
    }
    return "Records " + from + " · since " + station.since;
  }

  global.BetterWeatherPeriodCard = { describe, describeSource };
})(typeof window !== "undefined" ? window : globalThis);

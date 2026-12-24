/**
 * NWS forecastGridData: parse ISO validTime intervals and align to an hourly timeline.
 * Exposes BetterWeatherGrid on window.
 */
(function (global) {
  "use strict";

  /**
   * Parse "2026-04-10T14:00:00+00:00/PT1H" or "2026-04-10T14:00:00+00:00/P3DT10H"
   * @returns {{ startMs: number, endMs: number } | null}
   */
  function parseValidTimeInterval(str) {
    if (!str || typeof str !== "string") return null;
    var slash = str.indexOf("/");
    if (slash < 0) return null;
    var startStr = str.slice(0, slash);
    var durStr = str.slice(slash + 1);
    var startMs = Date.parse(startStr);
    if (isNaN(startMs)) return null;
    var durMs = parseIsoDurationMs(durStr);
    if (durMs == null || durMs <= 0) return null;
    return { startMs: startMs, endMs: startMs + durMs };
  }

  /** ISO 8601 duration to milliseconds (P…D, PT…H, M, S; combined). */
  function parseIsoDurationMs(s) {
    if (!s || s[0] !== "P") return null;
    var days = 0;
    var hours = 0;
    var minutes = 0;
    var seconds = 0;
    var tIndex = s.indexOf("T");
    var datePart = tIndex >= 0 ? s.slice(1, tIndex) : s.slice(1);
    var timePart = tIndex >= 0 ? s.slice(tIndex + 1) : "";

    var dm = datePart.match(/(\d+)D/);
    if (dm) days += parseInt(dm[1], 10);

    if (timePart) {
      var hm = timePart.match(/(\d+)H/);
      if (hm) hours += parseInt(hm[1], 10);
      var mm = timePart.match(/(\d+)M/);
      if (mm) minutes += parseInt(mm[1], 10);
      var sm = timePart.match(/(\d+(?:\.\d+)?)S/);
      if (sm) seconds += parseFloat(sm[1]);
    }

    return (
      ((days * 24 + hours) * 60 + minutes) * 60 + seconds
    ) * 1000;
  }

  function floorToHour(ms) {
    return Math.floor(ms / 3600000) * 3600000;
  }

  function ceilToHour(ms) {
    return Math.ceil(ms / 3600000) * 3600000;
  }

  /** How each NWS weather type is shown. Types not listed aren't precipitation. */
  var SHOWN_AS = {
    rain: "rain",
    rain_showers: "rain",
    drizzle: "rain",
    snow: "snow",
    snow_showers: "snow",
    freezing_rain: "freezingRain",
    freezing_drizzle: "freezingRain",
    sleet: "sleet",
    thunderstorms: "thunder",
  };

  /** NWS weather types that affect visibility or travel, in the order of the page's lines. */
  var HAZARD_TYPES = [
    "blowing_snow",
    "blowing_dust",
    "blowing_sand",
    "fog",
    "freezing_fog",
    "ice_fog",
    "freezing_spray",
    "haze",
    "smoke",
    "volcanic_ash",
    "hail",
  ];

  /** NWS coverage as a level: 1 slight chance, 2 chance, 3 likely, 4 definite. */
  var COVERAGE_LEVELS = {
    slight_chance: 1,
    isolated: 1,
    few: 1,
    patchy: 1,
    chance: 2,
    scattered: 2,
    areas: 2,
    likely: 3,
    numerous: 3,
    definite: 4,
    widespread: 4,
    occasional: 4,
    periods: 4,
    frequent: 4,
    intermittent: 4,
    brief: 4,
  };

  /** Coverages that only say how likely it is. The others also say how it falls or where. */
  var PLAIN_COVERAGES = ["slight_chance", "chance", "likely", "definite"];

  /**
   * An hour's level for each type, where 0 is not forecast. The details have the NWS
   * coverage for the types where it says more than the level, such as {rain: "scattered"}.
   * The hazards have the NWS coverage for each hazard forecast, or null if it isn't known.
   * Hail that is only a detail of a storm has "small_hail" or "large_hail" instead.
   */
  function emptyWeather() {
    return { rain: 0, thunder: 0, snow: 0, freezingRain: 0, sleet: 0, details: {}, hazards: {} };
  }

  /** NWS attributes for hail in a storm. They rank below any known coverage of hail itself. */
  var STORM_HAIL_RANKS = { small_hail: 0.25, large_hail: 0.5 };

  function hazardRank(coverage) {
    return COVERAGE_LEVELS[coverage] || STORM_HAIL_RANKS[coverage] || 0;
  }

  /**
   * A line has room for one coverage, so a hazard listed twice in an hour keeps the one
   * with the higher rank, or the first one if they are equal.
   */
  function addHazard(hour, type, coverage) {
    var rank = hazardRank(coverage);
    if (type in hour.hazards && rank <= hazardRank(hour.hazards[type])) return;
    hour.hazards[type] = rank ? coverage : null;
  }

  function addHazards(hour, entry) {
    if (HAZARD_TYPES.indexOf(entry.weather) >= 0) addHazard(hour, entry.weather, entry.coverage);
    if (!Array.isArray(entry.attributes)) return;
    entry.attributes.forEach(function (attribute) {
      /* The entry's coverage is for the storm, not for its hail */
      if (attribute in STORM_HAIL_RANKS) addHazard(hour, "hail", attribute);
    });
  }

  function addWeatherEntry(hour, entry) {
    if (entry) addHazards(hour, entry);
    var type = entry && SHOWN_AS[entry.weather];
    if (!type) return;
    var coverage = entry.coverage;
    /* Precipitation with a missing or unknown coverage is shown rather than hidden */
    var level = COVERAGE_LEVELS[coverage] || 1;
    var hasDetail = coverage in COVERAGE_LEVELS && PLAIN_COVERAGES.indexOf(coverage) < 0;
    if (level > hour[type]) {
      hour[type] = level;
      if (hasDetail) hour.details[type] = coverage;
      else delete hour.details[type];
    } else if (level === hour[type] && !hasDetail) {
      /* The word doesn't describe all of the precipitation at this level */
      delete hour.details[type];
    }
  }

  /**
   * For each hour start in [rangeStart, rangeEnd), apply last overlapping sample value.
   * @param {Array<{validTime: string, value: *}>} values
   * @param {function(*): number|null} mapValue
   */
  function alignNumericSeries(values, hourStarts, rangeStart, rangeEnd, mapValue) {
    var out = [];
    for (var h = 0; h < hourStarts.length; h++) {
      out.push(null);
    }
    if (!values || !values.length) return out;

    for (var i = 0; i < values.length; i++) {
      var row = values[i];
      var iv = parseValidTimeInterval(row.validTime);
      if (!iv) continue;
      var v = mapValue(row.value);
      if (v == null || isNaN(v)) continue;
      var h0 = Math.max(floorToHour(iv.startMs), rangeStart);
      var h1 = Math.min(ceilToHour(iv.endMs), rangeEnd);
      for (var t = h0; t < h1; t += 3600000) {
        var idx = Math.floor((t - rangeStart) / 3600000);
        if (idx >= 0 && idx < out.length) out[idx] = v;
      }
    }
    return out;
  }

  function alignWeatherSeries(values, hourStarts, rangeStart, rangeEnd) {
    var out = [];
    for (var h = 0; h < hourStarts.length; h++) {
      out.push(emptyWeather());
    }
    if (!values || !values.length) return out;

    for (var i = 0; i < values.length; i++) {
      var row = values[i];
      var iv = parseValidTimeInterval(row.validTime);
      if (!iv) continue;
      var list = row.value;
      if (!Array.isArray(list)) continue;
      var h0 = Math.max(floorToHour(iv.startMs), rangeStart);
      var h1 = Math.min(ceilToHour(iv.endMs), rangeEnd);
      for (var t = h0; t < h1; t += 3600000) {
        var idx = Math.floor((t - rangeStart) / 3600000);
        if (idx < 0 || idx >= out.length) continue;
        for (var j = 0; j < list.length; j++) addWeatherEntry(out[idx], list[j]);
      }
    }
    return out;
  }

  function layerValues(props, key) {
    var L = props[key];
    if (!L || !Array.isArray(L.values)) return [];
    return L.values;
  }

  function cToF(c) {
    if (c == null || isNaN(c)) return null;
    return (c * 9) / 5 + 32;
  }

  function kmhToMph(kmh) {
    if (kmh == null || isNaN(kmh)) return null;
    return kmh * 0.621371;
  }

  var INCHES_PER_UNIT = { mm: 1 / 25.4, m: 1000 / 25.4 };

  /**
   * NWS gives amounts as totals for a block of time, so they stay whole instead of
   * being copied onto hours. Zero is kept, because it differs from an unknown amount.
   * @returns {{startMs: number, endMs: number, inches: number, from: number, to: number}[]}
   *   startMs and endMs are the whole block. from and to are the part in the timeline, as
   *   the index of its first hour and of the hour after its last.
   */
  function amountBlocks(props, key, rangeStart, rangeEnd) {
    var unit = String((props[key] && props[key].uom) || "").split(":").pop();
    var inchesPerUnit = INCHES_PER_UNIT[unit];
    var blocks = [];
    /* No amount is better than one in the wrong unit */
    if (!inchesPerUnit) return blocks;
    layerValues(props, key).forEach(function (row) {
      var iv = parseValidTimeInterval(row.validTime);
      if (!iv || typeof row.value !== "number") return;
      var start = Math.max(floorToHour(iv.startMs), rangeStart);
      var end = Math.min(ceilToHour(iv.endMs), rangeEnd);
      if (start >= end) return;
      blocks.push({
        startMs: iv.startMs,
        endMs: iv.endMs,
        inches: row.value * inchesPerUnit,
        from: (start - rangeStart) / 3600000,
        to: (end - rangeStart) / 3600000,
      });
    });
    return blocks;
  }

  /**
   * @param {object} gridGeoJson - full /gridpoints/{wfo}/{x},{y} Feature
   * @returns {object} timeline + aligned series
   */
  function buildHourlyTimeline(gridGeoJson) {
    var props = (gridGeoJson && gridGeoJson.properties) || {};
    var keys = [
      "temperature",
      "dewpoint",
      "windChill",
      "windSpeed",
      "windDirection",
      "windGust",
      "relativeHumidity",
      "probabilityOfPrecipitation",
      "skyCover",
      "probabilityOfThunder",
      "quantitativePrecipitation",
    ];

    var minStart = Infinity;
    var maxEnd = -Infinity;

    function considerLayer(k) {
      var vals = layerValues(props, k);
      for (var i = 0; i < vals.length; i++) {
        var iv = parseValidTimeInterval(vals[i].validTime);
        if (!iv) continue;
        minStart = Math.min(minStart, iv.startMs);
        maxEnd = Math.max(maxEnd, iv.endMs);
      }
    }

    for (var ki = 0; ki < keys.length; ki++) considerLayer(keys[ki]);
    var wvals = layerValues(props, "weather");
    for (var wi = 0; wi < wvals.length; wi++) {
      var wiv = parseValidTimeInterval(wvals[wi].validTime);
      if (wiv) {
        minStart = Math.min(minStart, wiv.startMs);
        maxEnd = Math.max(maxEnd, wiv.endMs);
      }
    }

    if (!isFinite(minStart) || !isFinite(maxEnd) || maxEnd <= minStart) {
      return {
        hourStarts: [],
        hourMs: [],
        temperatureF: [],
        dewpointF: [],
        windChillF: [],
        windMph: [],
        windDirectionDeg: [],
        gustMph: [],
        relativeHumidity: [],
        pop: [],
        skyCover: [],
        thunderPct: [],
        weather: [],
        earlierWeather: [],
        hasWeather: false,
        amounts: { liquid: [], snow: [], ice: [] },
        updateTime: props.updateTime || null,
      };
    }

    var rangeStart = floorToHour(minStart);
    var rangeEnd = ceilToHour(maxEnd);

    // Clamp the displayed timeline to start at the user's current hour (when within range).
    var nowFloorHour = floorToHour(Date.now());
    if (nowFloorHour > rangeStart && nowFloorHour < rangeEnd) {
      rangeStart = nowFloorHour;
    }

    var hourStarts = [];
    for (var t = rangeStart; t < rangeEnd; t += 3600000) {
      hourStarts.push(t);
    }

    var id = function (x) {
      return typeof x === "number" ? x : null;
    };

    var tempC = alignNumericSeries(
      layerValues(props, "temperature"),
      hourStarts,
      rangeStart,
      rangeEnd,
      id
    );
    var dewC = alignNumericSeries(
      layerValues(props, "dewpoint"),
      hourStarts,
      rangeStart,
      rangeEnd,
      id
    );
    var wcC = alignNumericSeries(
      layerValues(props, "windChill"),
      hourStarts,
      rangeStart,
      rangeEnd,
      id
    );
    var windKmh = alignNumericSeries(
      layerValues(props, "windSpeed"),
      hourStarts,
      rangeStart,
      rangeEnd,
      id
    );
    var windDirectionDeg = alignNumericSeries(
      layerValues(props, "windDirection"),
      hourStarts,
      rangeStart,
      rangeEnd,
      id
    );
    var gustKmh = alignNumericSeries(
      layerValues(props, "windGust"),
      hourStarts,
      rangeStart,
      rangeEnd,
      id
    );
    var rh = alignNumericSeries(
      layerValues(props, "relativeHumidity"),
      hourStarts,
      rangeStart,
      rangeEnd,
      id
    );
    var pop = alignNumericSeries(
      layerValues(props, "probabilityOfPrecipitation"),
      hourStarts,
      rangeStart,
      rangeEnd,
      id
    );
    var sky = alignNumericSeries(
      layerValues(props, "skyCover"),
      hourStarts,
      rangeStart,
      rangeEnd,
      id
    );
    var thunder = alignNumericSeries(
      layerValues(props, "probabilityOfThunder"),
      hourStarts,
      rangeStart,
      rangeEnd,
      id
    );

    var weather = alignWeatherSeries(wvals, hourStarts, rangeStart, rangeEnd);

    /* The hours before the timeline that its first liquid total also covers */
    var liquid = amountBlocks(props, "quantitativePrecipitation", rangeStart, rangeEnd);
    var liquidStart = liquid.reduce(function (start, block) {
      return Math.min(start, floorToHour(block.startMs));
    }, rangeStart);
    var earlierHours = [];
    for (var e = liquidStart; e < rangeStart; e += 3600000) earlierHours.push(e);
    var earlierWeather = alignWeatherSeries(wvals, earlierHours, liquidStart, rangeStart);

    var temperatureF = tempC.map(cToF);
    var dewpointF = dewC.map(cToF);
    var windChillF = wcC.map(cToF);
    var windMph = windKmh.map(kmhToMph);
    var gustMph = gustKmh.map(kmhToMph);

    return {
      hourStarts: hourStarts,
      hourMs: hourStarts.slice(),
      temperatureF: temperatureF,
      dewpointF: dewpointF,
      windChillF: windChillF,
      windMph: windMph,
      windDirectionDeg: windDirectionDeg,
      gustMph: gustMph,
      relativeHumidity: rh,
      pop: pop,
      skyCover: sky,
      thunderPct: thunder,
      weather: weather,
      earlierWeather: earlierWeather,
      /* Without any, the hours above say nothing is forecast when it isn't known */
      hasWeather: wvals.length > 0,
      amounts: {
        liquid: liquid,
        snow: amountBlocks(props, "snowfallAmount", rangeStart, rangeEnd),
        ice: amountBlocks(props, "iceAccumulation", rangeStart, rangeEnd),
      },
      updateTime: props.updateTime || null,
      rangeStartMs: rangeStart,
      rangeEndMs: rangeEnd,
    };
  }

  /** Percent for each hour: the NWS thunder percentage, or else one based on the level. */
  function thunderLine(timeline) {
    return timeline.weather.map(function (hour, i) {
      var percent = timeline.thunderPct[i];
      if (percent != null) return percent;
      return hour.thunder ? hour.thunder * 22 : null;
    });
  }

  var PRECIPITATION_TYPES = ["rain", "snow", "freezingRain", "sleet"];

  /** The types forecast in at least one hour of a timeline's weather, in the order of the page's rows. */
  function precipitationTypes(weather) {
    return PRECIPITATION_TYPES.filter(function (type) {
      return weather.some(function (hour) {
        return hour[type] > 0;
      });
    });
  }

  /**
   * The amount blocks for each row that shows totals: a precipitation type, or "liquid"
   * for the row of its own. Rows with nothing above zero are left out.
   */
  function precipitationTotals(timeline) {
    var types = precipitationTypes(timeline.weather);
    var amounts = timeline.amounts;
    var rows = {};
    if (types.indexOf("snow") >= 0) rows.snow = amounts.snow;
    if (types.indexOf("freezingRain") >= 0) rows.freezingRain = amounts.ice;
    /* NWS doesn't say how much of the liquid is rain, unless rain is all there is. The
       first total can include snow or ice from hours that are already over. */
    var liquidTypes = precipitationTypes(timeline.earlierWeather.concat(timeline.weather));
    var onlyRain = types.length === 1 && liquidTypes.length === 1 && types[0] === "rain";
    rows[onlyRain ? "rain" : "liquid"] = amounts.liquid;
    Object.keys(rows).forEach(function (row) {
      var hasTotal = rows[row].some(function (block) {
        return block.inches > 0;
      });
      if (!hasTotal) delete rows[row];
    });
    return rows;
  }

  /**
   * A row for each hazard forecast in at least one hour of a timeline's weather. Its blocks
   * are runs of hours with the same coverage, or the same size for a storm's hail.
   * @returns {{type: string, blocks: {from: number, to: number, coverage: string|null}[]}[]}
   *   from and to are the index of a block's first hour and of the hour after its last.
   */
  function hazardRows(weather) {
    return HAZARD_TYPES.map(function (type) {
      var blocks = [];
      weather.forEach(function (hour, i) {
        if (!(type in hour.hazards)) return;
        var coverage = hour.hazards[type];
        var last = blocks[blocks.length - 1];
        if (last && last.to === i && last.coverage === coverage) last.to = i + 1;
        else blocks.push({ from: i, to: i + 1, coverage: coverage });
      });
      return { type: type, blocks: blocks };
    }).filter(function (row) {
      return row.blocks.length > 0;
    });
  }

  global.BetterWeatherGrid = {
    parseValidTimeInterval: parseValidTimeInterval,
    buildHourlyTimeline: buildHourlyTimeline,
    thunderLine: thunderLine,
    precipitationTypes: precipitationTypes,
    precipitationTotals: precipitationTotals,
    hazardRows: hazardRows,
  };
})(typeof window !== "undefined" ? window : this);

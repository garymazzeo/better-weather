/**
 * Text for chart values, and placement of the number labels on the charts.
 * No canvas or DOM access, so it can be tested in Node.
 */
(function (global) {
  "use strict";

  const COVERAGE_WORDS = ["None", "Slight chance", "Chance", "Likely", "Definite"];

  /** Legend wording for the NWS coverages that say more than how likely it is. */
  const DETAIL_WORDS = {
    isolated: "isolated",
    few: "in a few places",
    patchy: "patchy",
    scattered: "scattered",
    areas: "in some areas",
    numerous: "in many places",
    widespread: "widespread",
    occasional: "occasional",
    periods: "in periods",
    frequent: "frequent",
    intermittent: "intermittent",
    brief: "brief",
  };

  function round(v) {
    return String(Math.round(v));
  }

  function coverageWord(v) {
    return COVERAGE_WORDS[Math.round(v)] || "";
  }

  /**
   * toText: value without its unit; unit: added in legends; labelUnit: added on the lines;
   * labelZero: zero is worth a label on the line; noLabel: the axis says it all;
   * width: legend room in characters, for values that share a legend.
   */
  const FORMATS = {
    temperature: { toText: round, unit: "°", labelUnit: "°", labelZero: true, width: 4 },
    speed: { toText: round, unit: " mph", labelUnit: "", width: 6 },
    percent: { toText: round, unit: "%", labelUnit: "%", width: 4 },
    coverage: { toText: coverageWord, unit: "", noLabel: true },
  };

  function isMissing(v) {
    return v == null || isNaN(v);
  }

  /**
   * Legend text, such as "47°". Missing values show a dash.
   * @param {string} [detail] - NWS coverage to add, as in "Chance, scattered"
   */
  function formatValue(format, v, detail) {
    if (isMissing(v)) return "–";
    const text = FORMATS[format].toText(v) + FORMATS[format].unit;
    return detail ? text + ", " + DETAIL_WORDS[detail] : text;
  }

  /** Precipitation and thunder in a sentence, in the order they are said. */
  const SPOKEN_TYPES = {
    rain: "rain",
    snow: "snow",
    freezingRain: "freezing rain",
    sleet: "sleet",
    thunder: "thunder",
  };

  /** Level from BetterWeatherGrid as words, such as "chance of rain" or "snow likely". */
  function spokenLikelihood(name, level) {
    if (level === 4) return name;
    return level === 3 ? name + " likely" : coverageWord(level).toLowerCase() + " of " + name;
  }

  /** NWS words for the percentage of the sky that clouds cover. */
  function skyWords(percent, isDay) {
    if (percent <= 5) return isDay ? "sunny" : "clear";
    if (percent <= 25) return isDay ? "mostly sunny" : "mostly clear";
    if (percent <= 50) return "partly cloudy";
    return percent <= 87 ? "mostly cloudy" : "cloudy";
  }

  /** Each kind of precipitation and thunder in an hour, or else the sky if it is known. */
  function conditions(timeline, index, isDay) {
    const weather = timeline.weather[index];
    const sky = timeline.skyCover[index];
    const types = Object.keys(SPOKEN_TYPES).filter(function (type) {
      return weather[type] > 0;
    });
    if (!types.length) return isMissing(sky) ? [] : [skyWords(sky, isDay)];
    return types.map(function (type) {
      return spokenLikelihood(SPOKEN_TYPES[type], weather[type]);
    });
  }

  /** An hour's temperature and first condition, such as "43° Sunny", for the page title. */
  function briefWeather(timeline, index, isDay) {
    const temperature = timeline.temperatureF[index];
    const condition = conditions(timeline, index, isDay)[0];
    const parts = [];
    if (!isMissing(temperature)) parts.push(formatValue("temperature", temperature));
    if (condition) parts.push(condition.charAt(0).toUpperCase() + condition.slice(1));
    return parts.join(" ");
  }

  /**
   * An hour's main weather for screen readers, such as "28°, snow likely, 62% chance of
   * precipitation, wind 12 mph". Leaves out what isn't known.
   * @param {object} timeline - from BetterWeatherGrid.buildHourlyTimeline
   */
  function describeHour(timeline, index, isDay) {
    const temperature = timeline.temperatureF[index];
    const chance = timeline.pop[index];
    const wind = timeline.windMph[index];
    const hazards = timeline.weather[index].hazards;
    let parts = [];
    if (!isMissing(temperature)) parts.push(formatValue("temperature", temperature));
    parts = parts.concat(conditions(timeline, index, isDay));
    Object.keys(hazards).forEach(function (type) {
      const isInStorms = hazards[type] in STORM_HAIL;
      parts.push(nwsName(type).toLowerCase() + (isInStorms ? " in any storms" : ""));
    });
    if (chance > 0) parts.push(formatValue("percent", chance) + " chance of precipitation");
    if (!isMissing(wind)) parts.push("wind " + formatValue("speed", wind));
    return parts.join(", ");
  }

  /** Text beside a point, or "" for no label. */
  function formatLabel(format, v) {
    const f = FORMATS[format];
    if (f.noLabel || isMissing(v) || (v === 0 && !f.labelZero)) return "";
    return f.toText(v) + f.labelUnit;
  }

  function legendWidth(format) {
    return FORMATS[format].width;
  }

  /** How each row's block totals are written: NWS measures snow less finely than liquid. */
  const TOTALS = {
    rain: { decimals: 2, substance: " of rain" },
    snow: { decimals: 1, substance: " of snow" },
    freezingRain: { decimals: 2, substance: " of ice" },
    liquid: { decimals: 2, substance: "" },
  };

  /** Rounded inches. An amount too small to show is "<0.01", not zero. */
  function inchesText(row, inches) {
    const decimals = TOTALS[row].decimals;
    const text = inches.toFixed(decimals);
    return Number(text) === 0 ? "<" + Math.pow(10, -decimals).toFixed(decimals) : text;
  }

  function formatHour(ms, timeZone) {
    return new Intl.DateTimeFormat("en-US", { timeZone: timeZone, hour: "numeric" }).format(
      new Date(ms)
    );
  }

  /** Legend text for a whole block, such as "0.2 in of snow, 10 AM–4 PM". */
  function formatTotal(row, block, timeZone) {
    return (
      inchesText(row, block.inches) + " in" + TOTALS[row].substance + ", " +
      formatHour(block.startMs, timeZone) + "–" + formatHour(block.endMs, timeZone)
    );
  }

  /**
   * Text inside a block's box, such as "0.2 in", or as much of it as there is room for.
   * @param {function(string): boolean} fits
   */
  function formatBlockLabel(row, inches, fits) {
    const number = inchesText(row, inches);
    if (fits(number + " in")) return number + " in";
    return fits(number) ? number : "";
  }

  /** An NWS name as text: "blowing_snow" is "Blowing snow". */
  function nwsName(name) {
    return name.charAt(0).toUpperCase() + name.slice(1).replace(/_/g, " ");
  }

  /** Hail that NWS gives only as a detail of a storm, so it depends on there being one. */
  const STORM_HAIL = {
    small_hail: "Small, in any storms",
    large_hail: "Large, in any storms",
  };

  /**
   * Legend text for a hazard whose name is beside it. For hazards, NWS coverage is mostly
   * about how much of the area is affected, so it isn't given as a likelihood.
   * @param {object|null} block - null if the hazard isn't forecast
   */
  function formatHazardCoverage(block) {
    if (!block) return "None";
    if (!block.coverage) return "";
    return STORM_HAIL[block.coverage] || nwsName(block.coverage);
  }

  /** Text inside a hazard's box, or as much of it as there is room for. */
  function formatHazardBlock(type, block, fits) {
    const text = formatHazardCoverage(block) || nwsName(type);
    if (fits(text)) return text;
    const size = block.coverage in STORM_HAIL ? text.split(",")[0] : "";
    return size && fits(size) ? size : "";
  }

  /* Text box around a baseline, for 12px labels */
  const ASCENT = 10;
  const DESCENT = 2;
  const LINE_HEIGHT = ASCENT + DESCENT + 1;
  /* Baseline distance from the point, clear of the selected hour's ring */
  const ABOVE = 8;
  const BELOW = 16;

  /**
   * Choose a baseline for each label, above or below its point, so that none
   * overlap. A label that fits in neither place is left out. Labels at the ends
   * of the timeline move sideways to stay inside the area.
   * @param {object[][]} columns - one array per labeled hour of {x, y, width}
   * @param {object} area - {left, right, top, bottom} that labels must stay inside
   * @returns {object[]} the labels that fit, each with a baseline
   */
  function placeLabels(columns, area) {
    const placed = [];

    function fits(label, baseline) {
      if (baseline - ASCENT < area.top || baseline + DESCENT > area.bottom) return false;
      return placed.every(function (other) {
        return (
          Math.abs(other.baseline - baseline) >= LINE_HEIGHT ||
          Math.abs(other.x - label.x) >= (other.width + label.width) / 2 + 2
        );
      });
    }

    columns.forEach(function (column) {
      const inside = column.map(function (label) {
        const half = label.width / 2;
        const x = Math.max(area.left + half, Math.min(area.right - half, label.x));
        return Object.assign({}, label, { x: x });
      });
      const sorted = inside.sort(function (a, b) {
        return a.y - b.y;
      });
      /* Outermost lines first: they have free space on their outer side */
      const bottom = sorted.length > 1 ? sorted.pop() : null;
      const order = bottom ? [sorted[0], bottom].concat(sorted.slice(1)) : sorted;

      order.forEach(function (label) {
        const spots = [label.y - ABOVE, label.y + BELOW];
        if (label === bottom) spots.reverse();
        for (let i = 0; i < spots.length; i++) {
          if (!fits(label, spots[i])) continue;
          placed.push(Object.assign({}, label, { baseline: spots[i] }));
          return;
        }
      });
    });
    return placed;
  }

  global.BetterWeatherLabels = {
    formatValue: formatValue,
    describeHour: describeHour,
    briefWeather: briefWeather,
    formatLabel: formatLabel,
    legendWidth: legendWidth,
    formatHour: formatHour,
    formatTotal: formatTotal,
    formatBlockLabel: formatBlockLabel,
    formatHazard: nwsName,
    formatHazardCoverage: formatHazardCoverage,
    formatHazardBlock: formatHazardBlock,
    placeLabels: placeLabels,
  };
})(typeof window !== "undefined" ? window : this);

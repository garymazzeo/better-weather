/**
 * Record highs and lows from ACIS, the regional climate centers' database
 * (https://www.rcc-acis.org/docs_webservices.html).
 * No page access: the caller passes in the function that makes requests.
 */
(function (global) {
  "use strict";

  /** A station this close, in miles and feet, has the same weather as the location. */
  var NEARBY_MILES = 15;
  var NEARBY_FEET = 1000;
  /** Search box half-widths in degrees: nearby stations, then official NWS sites. */
  var NEARBY_DEGREES = 0.4;
  var OFFICIAL_DEGREES = 2;
  /** Years a record must be based on. */
  var MIN_YEARS = 30;
  /** Some stations report weeks late. */
  var MAX_DAYS_LATE = 60;
  /** Stations to try before giving up on one kind. */
  var MAX_TRIES = 3;
  /** Degrees from the record that count as near it. */
  var NEAR_DEGREES = 3;

  var DAY_MS = 86400000;
  /* Values above -100 degrees, which is all but the missing ones */
  var YEARS_WITH_DATA = { reduce: "cnt_ge_-100" };

  function milesBetween(lat1, lon1, lat2, lon2) {
    var rad = Math.PI / 180;
    var a =
      Math.pow(Math.sin(((lat2 - lat1) * rad) / 2), 2) +
      Math.cos(lat1 * rad) *
        Math.cos(lat2 * rad) *
        Math.pow(Math.sin(((lon2 - lon1) * rad) / 2), 2);
    return 3959 * 2 * Math.asin(Math.sqrt(a));
  }

  /** Whether highs and lows both cover enough years and are still being reported. */
  function isLongRunning(station, today) {
    var ranges = station.valid_daterange || [];
    var now = Date.parse(today);
    return (
      ranges.length === 2 &&
      ranges.every(function (range) {
        return (
          range.length === 2 &&
          now - Date.parse(range[0]) >= MIN_YEARS * 365.25 * DAY_MS &&
          now - Date.parse(range[1]) <= MAX_DAYS_LATE * DAY_MS
        );
      })
    );
  }

  /** Stations that have a position, nearest first, each with its distance in miles. */
  function byDistance(stations, place) {
    return stations
      .filter(function (station) {
        return station.ll;
      })
      .map(function (station) {
        var miles = milesBetween(place.lat, place.lon, station.ll[1], station.ll[0]);
        return Object.assign({ miles: miles }, station);
      })
      .sort(function (a, b) {
        return a.miles - b.miles;
      });
  }

  function nearbyStations(stations, place, today) {
    return byDistance(stations, place).filter(function (station) {
      var climb =
        place.feet == null || station.elev == null ? 0 : Math.abs(station.elev - place.feet);
      return (
        station.miles <= NEARBY_MILES && climb <= NEARBY_FEET && isLongRunning(station, today)
      );
    });
  }

  function findStations(request, params) {
    return request(
      "StnMeta",
      Object.assign({ elems: ["maxt", "mint"], meta: ["name", "sids", "valid_daterange"] }, params)
    ).then(function (data) {
      return (data && data.meta) || [];
    });
  }

  function stationsAround(request, place, degrees, params) {
    var box = {
      bbox: [place.lon - degrees, place.lat - degrees, place.lon + degrees, place.lat + degrees]
        .map(function (n) {
          return n.toFixed(1);
        })
        .join(","),
    };
    return findStations(request, Object.assign(box, params));
  }

  /**
   * The official NWS climate sites, nearest first. ACIS lists these without a
   * position, but names each after its airport: "DTWthr" is the site for DTW.
   */
  function officialSites(request, place, today) {
    /* Only what is needed: ACIS can take many seconds over an area this large */
    var fields = { elems: ["maxt"], meta: ["sids", "ll"] };
    return stationsAround(request, place, OFFICIAL_DEGREES, fields).then(function (stations) {
      var ids = [];
      var miles = {};
      byDistance(stations, place).forEach(function (station) {
        station.sids.forEach(function (sid) {
          var airport = sid.match(/^([A-Z]{3}) 3$/);
          if (!airport) return;
          var id = airport[1] + "thr 9";
          ids.push(id);
          miles[id] = station.miles;
        });
      });
      if (!ids.length) return [];
      return findStations(request, { sids: ids.join(",") }).then(function (sites) {
        return sites
          .filter(function (site) {
            return isLongRunning(site, today);
          })
          .sort(function (a, b) {
            return ids.indexOf(a.sids[0]) - ids.indexOf(b.sids[0]);
          })
          .map(function (site) {
            return Object.assign({ official: true, miles: miles[site.sids[0]] }, site);
          });
      });
    });
  }

  /**
   * The date a period's record is for. A night's low usually comes near dawn, so
   * it belongs to the date the night ends.
   */
  function periodDate(period) {
    return String((period.isDaytime ? period.startTime : period.endTime) || "").slice(0, 10);
  }

  function dayBefore(date) {
    return new Date(Date.parse(date) - DAY_MS).toISOString().slice(0, 10);
  }

  /** One element's records as {"12-23": {value, year}}, without those based on few years. */
  function parseRecords(rows) {
    var records = {};
    (rows || []).forEach(function (row) {
      var value = parseFloat(row[0][0]);
      if (isNaN(value) || !(Number(row[1]) >= MIN_YEARS)) return;
      records[row[0][1].slice(5)] = { value: value, year: row[0][1].slice(0, 4) };
    });
    return records;
  }

  /** {highs, lows} for a station, or null if it lacks a record for any of the dates. */
  function stationRecords(request, station, dates) {
    var first = dates[0].slice(5);
    var last = dates[dates.length - 1].slice(5);
    function element(name, reduce) {
      return {
        name: name,
        interval: "dly",
        duration: "dly",
        smry: [{ reduce: reduce, add: "date" }, YEARS_WITH_DATA],
        smry_only: 1,
        groupby: ["year", first, last],
      };
    }
    return request("StnData", {
      sid: station.sids[0],
      sdate: "por",
      edate: dayBefore(dates[0]),
      meta: ["name"],
      elems: [element("maxt", "max"), element("mint", "min")],
    }).then(function (data) {
      if (!data || !data.smry) return null;
      var highs = parseRecords(data.smry[0]);
      var lows = parseRecords(data.smry[1]);
      var complete = dates.every(function (date) {
        return highs[date.slice(5)] && lows[date.slice(5)];
      });
      return complete ? { station: station, highs: highs, lows: lows } : null;
    });
  }

  function firstWithRecords(request, stations, dates) {
    return stations.slice(0, MAX_TRIES).reduce(function (previous, station) {
      return previous.then(function (found) {
        return found || stationRecords(request, station, dates);
      });
    }, Promise.resolve(null));
  }

  /**
   * Records for the periods' dates, from the nearest long-running station if one is
   * close, or else from the nearest official NWS climate site.
   * @param {function(string, object): Promise} request - calls an ACIS method
   * @param {object} place - {lat, lon, feet}, where feet can be null
   * @param {object[]} periods - from the NWS forecast
   * @returns {Promise<object|null>} {station, highs, lows}
   */
  function load(request, place, periods) {
    var dates = periods.map(periodDate).filter(Boolean).sort();
    if (!dates.length) return Promise.resolve(null);
    var today = dates[0];
    return stationsAround(request, place, NEARBY_DEGREES, {
      meta: ["name", "sids", "ll", "elev", "valid_daterange"],
    })
      .then(function (stations) {
        return firstWithRecords(request, nearbyStations(stations, place, today), dates);
      })
      .then(function (found) {
        if (found) return found;
        return officialSites(request, place, today).then(function (sites) {
          return firstWithRecords(request, sites, dates);
        });
      });
  }

  /** Card text for a period, such as {text: "Record high 61° (2015)", near: false}. */
  function describe(period, records) {
    if (typeof period.temperature !== "number" || (period.temperatureUnit || "F") !== "F") {
      return null;
    }
    var kind = period.isDaytime ? "high" : "low";
    var record = (period.isDaytime ? records.highs : records.lows)[periodDate(period).slice(5)];
    if (!record) return null;
    /* Degrees left before the forecast reaches the record */
    var margin = (record.value - period.temperature) * (period.isDaytime ? 1 : -1);
    var start = "Record " + kind;
    if (margin < 0) start = (period.isDaytime ? "Above" : "Below") + " record " + kind;
    else if (margin === 0) start = "Ties record " + kind;
    else if (margin <= NEAR_DEGREES) start = "Near record " + kind;
    return {
      text: start + " " + record.value + "° (" + record.year + ")",
      near: margin <= NEAR_DEGREES,
    };
  }

  /** Where the records come from, such as "Records from Chelsea, 2 miles away · since 1901". */
  function describeSource(records) {
    var station = records.station;
    var name = station.name
      .toLowerCase()
      .replace(/\b[a-z]/g, function (letter) {
        return letter.toUpperCase();
      })
      .replace(/ Of /g, " of ");
    var miles = Math.max(1, Math.round(station.miles));
    return (
      "Records from " + name + ", " + miles + (miles === 1 ? " mile" : " miles") + " away" +
      (station.official ? " (nearest official NWS climate site)" : "") +
      " · since " + station.valid_daterange[0][0].slice(0, 4)
    );
  }

  global.BetterWeatherRecords = {
    load: load,
    describe: describe,
    describeSource: describeSource,
  };
})(typeof window !== "undefined" ? window : this);

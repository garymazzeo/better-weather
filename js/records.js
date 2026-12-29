/**
 * Record highs and lows from ACIS, the regional climate centers' database
 * (https://www.rcc-acis.org/docs_webservices.html).
 * No page access: the caller passes in the function that makes requests, and the
 * storage that keeps the last location's records for the next visit.
 */
(function (global) {
  "use strict";

  /** A station this close, in miles and feet, has the same weather as the location. */
  const NEARBY_MILES = 15;
  const NEARBY_FEET = 1000;
  /** Search box half-widths in degrees: nearby stations, then official NWS sites. */
  const NEARBY_DEGREES = 0.4;
  const OFFICIAL_DEGREES = 2;
  /** Years a record must be based on. */
  const MIN_YEARS = 30;
  /** Some stations report weeks late. */
  const MAX_DAYS_LATE = 60;
  /** Stations to try before giving up on one kind. */
  const MAX_TRIES = 3;
  /** Degrees from the record that count as near it. */
  const NEAR_DEGREES = 3;

  /**
   * Saved for one location, the last one viewed: {lat, lon, searchedOn, station,
   * byDate}. The position is from the station search, so short moves can't add up.
   */
  const STORAGE_KEY = "better-weather-records";
  /** A location this close to the saved one, in miles, counts as the same. */
  const SAME_PLACE_MILES = 1;
  /** Days before searching for a station again. */
  const MAX_STATION_DAYS = 30;

  const DAY_MS = 86400000;
  /* Values above -100 degrees, which is all but the missing ones */
  const YEARS_WITH_DATA = { reduce: "cnt_ge_-100" };

  function milesBetween(lat1, lon1, lat2, lon2) {
    const rad = Math.PI / 180;
    const a =
      Math.pow(Math.sin(((lat2 - lat1) * rad) / 2), 2) +
      Math.cos(lat1 * rad) *
        Math.cos(lat2 * rad) *
        Math.pow(Math.sin(((lon2 - lon1) * rad) / 2), 2);
    return 3959 * 2 * Math.asin(Math.sqrt(a));
  }

  /** Whether highs and lows both cover enough years and are still being reported. */
  function isLongRunning(station, today) {
    const ranges = station.valid_daterange || [];
    const now = Date.parse(today);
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
        const miles = milesBetween(place.lat, place.lon, station.ll[1], station.ll[0]);
        return Object.assign({ miles: miles }, station);
      })
      .sort(function (a, b) {
        return a.miles - b.miles;
      });
  }

  function nearbyStations(stations, place, today) {
    return byDistance(stations, place).filter(function (station) {
      const climb =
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
    const box = {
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
    const fields = { elems: ["maxt"], meta: ["sids", "ll"] };
    return stationsAround(request, place, OFFICIAL_DEGREES, fields).then(function (stations) {
      const ids = [];
      const miles = {};
      byDistance(stations, place).forEach(function (station) {
        station.sids.forEach(function (sid) {
          const airport = sid.match(/^([A-Z]{3}) 3$/);
          if (!airport) return;
          const id = airport[1] + "thr 9";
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
    const records = {};
    (rows || []).forEach(function (row) {
      const value = parseFloat(row[0][0]);
      if (isNaN(value) || !(Number(row[1]) >= MIN_YEARS)) return;
      records[row[0][1].slice(5)] = { value: value, year: row[0][1].slice(0, 4) };
    });
    return records;
  }

  /** The periods' dates in order, each listed once. */
  function periodDates(periods) {
    return periods
      .map(periodDate)
      .filter(function (date, i, all) {
        return date && all.indexOf(date) === i;
      })
      .sort();
  }

  /**
   * A station's records as {"2026-12-23": {high, low}}, or null if it lacks one for
   * any of the dates.
   */
  function stationRecords(request, station, dates, today) {
    const first = dates[0].slice(5);
    const last = dates[dates.length - 1].slice(5);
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
      edate: dayBefore(today),
      meta: ["name"],
      elems: [element("maxt", "max"), element("mint", "min")],
    }).then(function (data) {
      if (!data || !data.smry) return null;
      const highs = parseRecords(data.smry[0]);
      const lows = parseRecords(data.smry[1]);
      const records = {};
      const isComplete = dates.every(function (date) {
        const day = date.slice(5);
        records[date] = { high: highs[day], low: lows[day] };
        return highs[day] && lows[day];
      });
      return isComplete ? records : null;
    });
  }

  function firstWithRecords(request, stations, dates) {
    return stations.slice(0, MAX_TRIES).reduce(function (previous, station) {
      return previous.then(function (found) {
        if (found) return found;
        return stationRecords(request, station, dates, dates[0]).then(function (records) {
          return records && { station: station, byDate: records };
        });
      });
    }, Promise.resolve(null));
  }

  /**
   * Records from the nearest long-running station if one is close, or else from the
   * nearest official NWS climate site.
   */
  function searchForRecords(request, place, dates) {
    const today = dates[0];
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

  /**
   * The records saved for this place, or null. They can lack some of the periods'
   * dates. Deletes dates that have passed, and records for any other place.
   */
  function loadSaved(place, periods, storage) {
    const today = periodDates(periods)[0];
    if (!today) return null;
    try {
      const saved = JSON.parse(storage.getItem(STORAGE_KEY));
      if (!saved) return null;
      if (!(milesBetween(saved.lat, saved.lon, place.lat, place.lon) <= SAME_PLACE_MILES)) {
        storage.removeItem(STORAGE_KEY);
        return null;
      }
      /* Throws if the station is unreadable, here where it is caught */
      describeSource(saved);
      const dates = Object.keys(saved.byDate);
      const current = dates.filter(function (date) {
        return date >= today;
      });
      if (current.length < dates.length) {
        saved.byDate = pick(saved.byDate, current);
        save(saved, storage);
      }
      return saved;
    } catch (e) {
      /* Blocked or unreadable */
      return null;
    }
  }

  function pick(object, keys) {
    const picked = {};
    keys.forEach(function (key) {
      picked[key] = object[key];
    });
    return picked;
  }

  function save(records, storage) {
    try {
      storage.setItem(STORAGE_KEY, JSON.stringify(records));
    } catch (e) {
      /* Blocked or full */
    }
  }

  /** Counts calls to load, so that a slow one can't replace a newer one's records. */
  let loads = 0;

  /**
   * Records for the periods' dates. Requests only the dates that aren't saved, unless
   * it's time to search for a station again.
   * @param {function(string, object): Promise} request - calls an ACIS method
   * @param {object} place - {lat, lon, feet}, where feet can be null
   * @param {object[]} periods - from the NWS forecast
   * @param {Storage|null} storage - localStorage, or null if it is blocked
   * @returns {Promise<object|null>} {station, byDate}, for describe and describeSource
   */
  function load(request, place, periods, storage) {
    const dates = periodDates(periods);
    if (!dates.length) return Promise.resolve(null);
    const today = dates[0];
    const saved = loadSaved(place, periods, storage);
    const thisLoad = ++loads;

    function keep(records) {
      if (thisLoad === loads) save(records, storage);
      return records;
    }

    function search() {
      return searchForRecords(request, place, dates).then(function (found) {
        return (
          found &&
          keep(Object.assign({ lat: place.lat, lon: place.lon, searchedOn: today }, found))
        );
      });
    }

    /** The saved records and any missing dates, or null if the station lacks one. */
    function addMissing() {
      const missing = dates.filter(function (date) {
        return !saved.byDate[date];
      });
      if (!missing.length) return Promise.resolve(saved);
      return stationRecords(request, saved.station, missing, today).then(function (records) {
        const byDate = Object.assign({}, saved.byDate, records);
        return records && keep(Object.assign({}, saved, { byDate: byDate }));
      });
    }

    if (!saved) return search();
    const stationDays = (Date.parse(today) - Date.parse(saved.searchedOn)) / DAY_MS;
    let loaded;
    if (stationDays < MAX_STATION_DAYS) {
      loaded = addMissing().then(function (records) {
        return records || search();
      });
    } else {
      /* The saved station still works if the search doesn't */
      loaded = search()
        .catch(function () {
          return null;
        })
        .then(function (records) {
          return records || addMissing();
        });
    }
    return loaded.then(function (records) {
      return records || saved;
    });
  }

  /** Card text for a period, such as {text: "Record high 61° (2015)", near: false}. */
  function describe(period, records) {
    if (typeof period.temperature !== "number" || (period.temperatureUnit || "F") !== "F") {
      return null;
    }
    const kind = period.isDaytime ? "high" : "low";
    const record = (records.byDate[periodDate(period)] || {})[kind];
    if (!record) return null;
    /* Degrees left before the forecast reaches the record */
    const margin = (record.value - period.temperature) * (period.isDaytime ? 1 : -1);
    let start = "Record " + kind;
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
    const station = records.station;
    const name = station.name
      .toLowerCase()
      .replace(/\b[a-z]/g, function (letter) {
        return letter.toUpperCase();
      })
      .replace(/ Of /g, " of ");
    const miles = Math.max(1, Math.round(station.miles));
    return (
      "Records from " + name + ", " + miles + (miles === 1 ? " mile" : " miles") + " away" +
      (station.official ? " (nearest official NWS climate site)" : "") +
      " · since " + station.valid_daterange[0][0].slice(0, 4)
    );
  }

  global.BetterWeatherRecords = {
    load: load,
    loadSaved: loadSaved,
    describe: describe,
    describeSource: describeSource,
  };
})(typeof window !== "undefined" ? window : this);

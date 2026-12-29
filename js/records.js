/**
 * Record and average highs and lows from ACIS, the regional climate centers' database
 * (https://www.rcc-acis.org/docs_webservices.html).
 * Supplies facts only: BetterWeatherPeriodCard puts them into words.
 * Uses BetterWeatherPeriod to tell days from nights.
 * Owns saving, reusing and requesting them. No page access: the caller passes in the
 * storage that keeps the last location's records and averages for the next visit, and the
 * location module's getMore, which makes the requests and drops late replies.
 *
 * Here, a location's "records" are what one station has for it: {lat, lon, searchedOn,
 * station, byDate}, where byDate is {"2026-12-23": {high, low, averages}}. The high and
 * low are the records, as {value, year}, and averages is {high, low}, each a number or
 * null. Averages that failed to load are left out, and then the records also have an
 * error, and are shown but never saved.
 */
(function (global) {
  "use strict";

  /** A station this close, in miles and feet, has the same weather as the location. */
  const NEARBY_MILES = 15;
  const NEARBY_FEET = 1000;
  /** Search box half-widths in degrees: nearby stations, then official NWS sites. */
  const NEARBY_DEGREES = 0.4;
  const OFFICIAL_DEGREES = 2;
  /** What ACIS calls the period 1991–2020, which its averages are for. */
  const AVERAGES_PERIOD = "91";
  /** Years a record must be based on. */
  const MIN_YEARS = 30;
  /** Some stations report weeks late. */
  const MAX_DAYS_LATE = 60;
  /** Stations to try before giving up on one kind. */
  const MAX_TRIES = 3;

  /**
   * Saved for one location, the last one viewed, with a version. The position is from the
   * station search, so short moves can't add up.
   */
  const STORAGE_KEY = "better-weather-records";
  /** Increase this when saved data changes, to look up again what older versions saved. */
  const VERSION = 2;
  /** For data saved before it had a version. Never changes. */
  const FIRST_VERSION = 1;
  /** A location this close to the saved one, in miles, counts as the same. */
  const SAME_PLACE_MILES = 1;
  /** Days before searching for a station again. */
  const MAX_STATION_DAYS = 30;

  /** The climate service can be slow, but not this slow. */
  const TIMEOUT_MS = 30000;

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

  /**
   * Call an ACIS method.
   * @param {function(string, object, number): Promise} request - from the location module
   */
  function requestAcis(request, method, params) {
    const options = {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(params),
    };
    return request("https://data.rcc-acis.org/" + method, options, TIMEOUT_MS);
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
    const isNight = global.BetterWeatherPeriod.isNight(period);
    return String((isNight ? period.endTime : period.startTime) || "").slice(0, 10);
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

  /**
   * A station's averages as {"2026-12-23": {high, low}}, with null for those it lacks.
   * Dates can be left out.
   */
  function stationAverages(request, station, dates) {
    return request("StnData", {
      sid: station.sids[0],
      sdate: dates[0],
      edate: dates[dates.length - 1],
      meta: ["name"],
      elems: [
        { name: "maxt", normal: AVERAGES_PERIOD },
        { name: "mint", normal: AVERAGES_PERIOD },
      ],
    }).then(function (data) {
      const averages = {};
      if (data && data.data) {
        data.data.forEach(function (row) {
          averages[row[0]] = { high: parseAverage(row[1]), low: parseAverage(row[2]) };
        });
      } else if (!data || !/no data/i.test(data.error)) {
        /* Unlike a station without averages, this can work the next time */
        throw new Error((data && data.error) || "No reply about averages");
      }
      return averages;
    });
  }

  /** Whole degrees, or null if it is missing. */
  function parseAverage(text) {
    const value = Math.round(parseFloat(text));
    return isNaN(value) ? null : value;
  }

  /**
   * A station's records and averages for the dates, or null if it lacks a record for any
   * of them.
   * @returns {Promise<{byDate: object, error: Error|undefined}|null>} the error is why
   *   the averages are left out
   */
  function stationData(request, station, dates, today) {
    /* Requested together, but the averages only matter if there are records */
    const recordsLoaded = stationRecords(request, station, dates, today);
    const averagesLoaded = stationAverages(request, station, dates).then(
      function (averages) {
        return { averages: averages };
      },
      function (err) {
        return { error: err };
      }
    );
    return recordsLoaded.then(function (byDate) {
      if (!byDate) return null;
      return averagesLoaded.then(function (loaded) {
        if (loaded.error) return { byDate: byDate, error: loaded.error };
        dates.forEach(function (date) {
          byDate[date].averages = loaded.averages[date] || { high: null, low: null };
        });
        return { byDate: byDate };
      });
    });
  }

  function hasAllAverages(byDate) {
    return Object.keys(byDate).every(function (date) {
      const averages = byDate[date].averages;
      return averages.high !== null && averages.low !== null;
    });
  }

  /**
   * The nearest station with records, or null. If it lacks averages and prefersAverages is
   * set, a farther one with both comes first.
   * @param {object[]} stations - nearest first
   * @returns {Promise<{station: object, byDate: object, error: Error|undefined}|null>}
   */
  function chooseStation(request, stations, dates, prefersAverages) {
    /** The nearest one with records but not all averages. */
    let recordsOnly = null;

    function tryFrom(index) {
      if (index >= Math.min(stations.length, MAX_TRIES)) return Promise.resolve(recordsOnly);
      const station = stations[index];
      return stationData(request, station, dates, dates[0]).then(function (data) {
        if (!data) return tryFrom(index + 1);
        /* A nearer station's records come first if this one may lack averages too */
        if (data.error && recordsOnly) throw data.error;
        const found = Object.assign({ station: station }, data);
        if (data.error || !prefersAverages || hasAllAverages(data.byDate)) return found;
        recordsOnly = recordsOnly || found;
        return tryFrom(index + 1);
      });
    }

    return tryFrom(0).catch(function (err) {
      if (!recordsOnly) throw err;
      return Object.assign({}, recordsOnly, { error: err });
    });
  }

  /**
   * Records and averages from the nearest long-running station that has both, if one is
   * close. Otherwise only the records, from the nearest one that has those. If none does,
   * whatever the nearest official NWS climate site has.
   */
  function searchForRecords(request, place, dates) {
    const today = dates[0];
    return stationsAround(request, place, NEARBY_DEGREES, {
      meta: ["name", "sids", "ll", "elev", "valid_daterange"],
    })
      .then(function (stations) {
        return chooseStation(request, nearbyStations(stations, place, today), dates, true);
      })
      .then(function (found) {
        if (found) return found;
        return officialSites(request, place, today).then(function (sites) {
          return chooseStation(request, sites, dates, false);
        });
      });
  }

  /**
   * The records saved for this place, or null. They can lack some of the periods'
   * dates. Deletes dates that have passed, and records for any other location or saved
   * by another version.
   */
  function loadSaved(place, today, storage) {
    try {
      const saved = JSON.parse(storage.getItem(STORAGE_KEY));
      if (!saved) return null;
      const version = "version" in saved ? saved.version : FIRST_VERSION;
      const miles = milesBetween(saved.lat, saved.lon, place.lat, place.lon);
      if (version !== VERSION || !(miles <= SAME_PLACE_MILES)) {
        storage.removeItem(STORAGE_KEY);
        return null;
      }
      /* Throws if the station is unreadable, here where it is caught */
      stationFacts(saved);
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
      storage.setItem(STORAGE_KEY, JSON.stringify(Object.assign({}, records, { version: VERSION })));
    } catch (e) {
      /* Blocked or full */
    }
  }

  /**
   * Records and averages for the dates. Requests only those that aren't saved, unless
   * it's time to search for a station again.
   * @param {function(string, object): Promise} request - calls an ACIS method. Rejects
   *   once the location is outdated, so an old one's records are never saved.
   * @param {object|null} saved - from loadSaved
   * @returns {Promise<object|null>} saved itself if there is nothing to add. With an error
   *   if averages failed.
   */
  function loadFresh(request, place, dates, saved, storage) {
    const today = dates[0];

    /* Without the elevation the station may be a poor choice, so search again next visit */
    function keep(records) {
      if (!records.error && place.feet !== null) save(records, storage);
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
      return stationData(request, saved.station, missing, today).then(function (added) {
        if (!added) return null;
        const byDate = Object.assign({}, saved.byDate, added.byDate);
        return keep(Object.assign({}, saved, added, { byDate: byDate }));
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
      /* The saved station still works if the search doesn't, unless it lacks a date */
      loaded = search().then(
        function (found) {
          if (found && !found.error) return found;
          return addMissing().then(
            function (records) {
              return records || found;
            },
            function (err) {
              if (!found) throw err;
              return found;
            }
          );
        },
        function (err) {
          return addMissing().then(function (records) {
            if (!records) throw err;
            return records;
          });
        }
      );
    }
    return loaded.then(function (records) {
      return records || saved;
    });
  }

  /**
   * The record and average high for a day, or low for a night.
   * @returns {{record: {value: number, year: string}|null, average: number|null}} null
   *   where there is none for its date
   */
  function find(period, records) {
    const kind = global.BetterWeatherPeriod.isNight(period) ? "low" : "high";
    const day = records.byDate[periodDate(period)] || {};
    const average = (day.averages || {})[kind];
    return {
      record: day[kind] || null,
      average: typeof average === "number" ? average : null,
    };
  }

  /**
   * The station the records come from. Throws if it is unreadable.
   * @returns {{name: string, miles: number, isOfficial: boolean, since: string}}
   *   since is the year its records start
   */
  function stationFacts(records) {
    const station = records.station;
    if (typeof station.name !== "string") throw new Error("Station without a name");
    return {
      name: station.name,
      miles: station.miles,
      isOfficial: !!station.official,
      since: station.valid_daterange[0][0].slice(0, 4),
    };
  }

  /**
   * @param {object} options
   * @param {Storage|null} options.storage - localStorage, or null if it is blocked
   */
  function create(options) {
    const storage = options.storage;
    /**
     * The last records that loaded: {location, dates, records}. The records are null if no
     * station has any, so that the search isn't repeated. If they have an error, or lack
     * a date, they are shown while requesting the rest.
     */
    let latest = null;

    function isForLatest(location) {
      return (
        !!latest &&
        latest.location.lat === location.lat &&
        latest.location.lon === location.lon
      );
    }

    /** Whether there is nothing more to request. */
    function isLatestComplete(dates) {
      return (
        !(latest.records && latest.records.error) &&
        dates.every(function (date) {
          return latest.dates.includes(date);
        })
      );
    }

    return {
      /**
       * Request the records for a forecast, and again after a failure, with an update each
       * time there is something to draw.
       * @param {function(object)} getMore - from the location module
       * @param {object} location - {lat, lon, feet}, where feet can be null
       * @param {object[]} periods - from the NWS forecast
       * @param {function(object)} onUpdate - receives {records, isLoading, isFresh}:
       *   first what loaded earlier or is saved, unless that is all there is, then the
       *   final records. After a failure, those are the ones from the first update again,
       *   or the records alone if only the averages failed.
       *   - records: for find and stationFacts, or null if there are none
       *   - isLoading: whether another update follows
       *   - isFresh: whether the records just arrived, and weren't already here
       */
      follow: function (getMore, location, periods, onUpdate) {
        const dates = periodDates(periods);
        /** What the last update showed. */
        let shown = null;

        function finish(records) {
          const isFresh = records !== shown;
          shown = records;
          onUpdate({ records: records, isLoading: false, isFresh: isFresh });
        }

        getMore({
          retryOnReturn: true,
          get: function (request) {
            if (!dates.length) return null;
            const known = isForLatest(location) ? latest.records : null;
            if (isForLatest(location) && isLatestComplete(dates)) {
              shown = known;
              return known;
            }
            const saved = loadSaved(location, dates[0], storage);
            shown = known || saved;
            onUpdate({ records: shown, isLoading: true, isFresh: false });
            const requestRecords = requestAcis.bind(null, request);
            return loadFresh(requestRecords, location, dates, saved, storage);
          },
          show: function (records) {
            if (dates.length) latest = { location: location, dates: dates, records: records };
            finish(records);
            /* Counts as a failure, so the averages are requested again */
            if (records && records.error) throw records.error;
          },
          fail: function (err) {
            console.warn(err);
            /* Records without their averages are already shown */
            if (shown && shown.error === err) return;
            finish(shown);
          },
        });
      },
    };
  }

  global.BetterWeatherRecords = {
    create: create,
    find: find,
    stationFacts: stationFacts,
  };
})(typeof window !== "undefined" ? window : this);

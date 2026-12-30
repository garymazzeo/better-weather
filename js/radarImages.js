/**
 * The weather service's radar images: which region's to use, which times there are, and
 * where to request them. No page access.
 */
(function (global) {
  "use strict";

  /**
   * Each has its own images. [west, south, east, north], from the service's
   * GetCapabilities. Where two overlap, the first is used: the mainland's images end at
   * its border, and the Caribbean's are centered on Puerto Rico.
   */
  const REGIONS = [
    ["alaska", [-176, 50, -126, 72]],
    ["conus", [-130, 20, -60, 55]],
    ["hawaii", [-164, 15, -151, 26]],
    ["carib", [-90, 10, -60, 25]],
    ["guam", [140, 9, 150, 18]],
  ];
  const HOUR_MS = 3600000;
  /** The past hour, 5 minutes apart, with both ends */
  const IMAGE_COUNT = 13;
  const STEP_MS = HOUR_MS / (IMAGE_COUNT - 1);

  /** The name of the region that covers a location, or null if none does. */
  function regionFor(lat, lon) {
    const found = REGIONS.find(function (region) {
      const box = region[1];
      return lon >= box[0] && lat >= box[1] && lon <= box[2] && lat <= box[3];
    });
    return found ? found[0] : null;
  }

  function layerName(region) {
    return region + "_bref_qcd";
  }

  function serviceUrl(region) {
    const layer = layerName(region);
    return "https://opengeo.ncep.noaa.gov/geoserver/" + region + "/" + layer + "/ows?service=WMS";
  }

  /** Where the list of times is. */
  function timesUrl(region) {
    return serviceUrl(region) + "&version=1.3.0&request=GetCapabilities";
  }

  /** The times in that list, oldest first, as the service writes them. */
  function readTimes(xml) {
    const match = xml.match(/<Dimension\b[^>]*\bname="time"[^>]*[^/]>([^<]*)</);
    if (!match) return [];
    return match[1]
      .split(",")
      .map(function (time) {
        return time.trim();
      })
      .filter(function (time) {
        return !isNaN(Date.parse(time));
      })
      .sort(function (a, b) {
        return Date.parse(a) - Date.parse(b);
      });
  }

  /**
   * The times to show for the past hour: 13 about 5 minutes apart, or as many as there are.
   * @param {string[]} times - from readTimes
   * @returns {string[]} oldest first, ending with the latest
   */
  function chooseTimes(times) {
    const latest = Date.parse(times[times.length - 1]);
    const isWanted = times.map(function () {
      return false;
    });
    for (let i = 0; times.length && i < IMAGE_COUNT; i++) {
      const target = latest - i * STEP_MS;
      let nearest = 0;
      times.forEach(function (time, n) {
        const distance = Math.abs(Date.parse(time) - target);
        if (distance < Math.abs(Date.parse(times[nearest]) - target)) nearest = n;
      });
      /* If not, there is a gap in the list, or it is short */
      if (Math.abs(Date.parse(times[nearest]) - target) < STEP_MS / 2) isWanted[nearest] = true;
    }
    return times.filter(function (time, n) {
      return isWanted[n];
    });
  }

  /** Address of a map tile, in which MapLibre fills in the bbox. */
  function tileUrl(region, time) {
    return (
      serviceUrl(region) +
      "&version=1.1.1&request=GetMap&layers=" +
      layerName(region) +
      "&styles=&srs=EPSG:3857&bbox={bbox-epsg-3857}&width=512&height=512" +
      "&format=image/png&transparent=true&time=" +
      encodeURIComponent(time)
    );
  }

  global.BetterWeatherRadarImages = {
    regionFor: regionFor,
    timesUrl: timesUrl,
    readTimes: readTimes,
    chooseTimes: chooseTimes,
    tileUrl: tileUrl,
  };
})(typeof window !== "undefined" ? window : this);

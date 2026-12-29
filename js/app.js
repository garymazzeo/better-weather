/**
 * Better Weather — NWS grid forecast, multi-panel Chart.js (weather.gov style).
 */

(function () {
  "use strict";

  /**
   * One entry per visible chart, in page order: {scroller, chart, marker, series: [{value,
   * ring, ...}], strips}. The liquid total row has only a scroller and a strip, and the
   * hazards have a marker too, with a strip for each hazard.
   */
  var chartViews = [];
  /** The selected hour, an index into chartHours, shared by every chart and legend. */
  var selectedHour = 0;
  var chartHours = [];
  var hourFormatter = null;
  var chartTimeZone = "UTC";
  var STORAGE_KEY = "better-weather-location";
  var activeLat = null;
  var activeLon = null;
  var forecastLoadInFlight = false;
  /** Counts loads, so that a late response to an earlier one can be ignored. */
  var latestLoad = 0;
  var pageReadyForTabRefresh = false;
  var lastPlaceInputs = { zip: "", city: "", state: "" };

  function $(id) {
    return document.getElementById(id);
  }

  function roundCoord(n) {
    return Math.round(Number(n) * 10000) / 10000;
  }

  function setStatus(id, message, kind) {
    var el = $(id);
    el.hidden = !message;
    el.textContent = message;
    el.className = "status-banner";
    if (kind) el.classList.add("status-banner--" + kind);
    el.setAttribute("role", kind === "error" ? "alert" : "status");
  }

  /** Show a message where it can be seen: in the location dialog if that is open. */
  function showStatus(message, kind) {
    var isInDialog = $("location-dialog").open;
    setStatus("dialog-status", isInDialog ? message : "", kind);
    setStatus("status-banner", isInDialog ? "" : message, kind);
  }

  function hideStatus() {
    setStatus("dialog-status", "");
    setStatus("status-banner", "");
  }

  function setLoading(isLoading) {
    var extraBtns = [
      "btn-geolocate",
      "btn-geolocate-hero",
      "btn-change-location",
      "btn-load-place",
      "btn-load-place-hero",
    ];
    for (var b = 0; b < extraBtns.length; b++) {
      var el = $(extraBtns[b]);
      if (el) el.disabled = isLoading;
    }
    var forms = ["form-place", "form-place-hero"];
    for (var f = 0; f < forms.length; f++) {
      var form = $(forms[f]);
      if (!form) continue;
      var inputs = form.querySelectorAll("button, input");
      for (var i = 0; i < inputs.length; i++) inputs[i].disabled = isLoading;
    }
  }

  /** A loading message is still true after the dialog closes, but its errors are not. */
  function onLocationDialogClose() {
    var status = $("dialog-status");
    if (!status.hidden && status.getAttribute("role") === "status") {
      showStatus(status.textContent, "loading");
    } else {
      setStatus("dialog-status", "");
    }
    markInvalidField(null);
  }

  /** Mark the field to correct, or none, and move there. */
  function markInvalidField(field) {
    ["zip", "city", "state"].forEach(function (name) {
      $("input-" + name).removeAttribute("aria-invalid");
      $("input-" + name + "-hero").removeAttribute("aria-invalid");
    });
    if (!field) return;
    field.setAttribute("aria-invalid", "true");
    field.focus();
  }

  function tryCloseLocationDialog() {
    var dlg = $("location-dialog");
    if (!dlg || typeof dlg.close !== "function") return;
    try {
      if (dlg.open) dlg.close();
    } catch (e) {
      /* ignore */
    }
  }

  /** Resolve PHP API path against this page so subpath deploys (e.g. /better-weather/) work. */
  function apiUrl(pathWithQuery) {
    try {
      return new URL(pathWithQuery, location.href).href;
    } catch (e) {
      return pathWithQuery;
    }
  }

  function apiFetchJson(url, options) {
    return fetch(url, options).then(function (res) {
      return res.json().then(function (data) {
        if (!res.ok) {
          var err = (data && data.error) || res.statusText || "Request failed";
          throw new Error(err);
        }
        return data;
      });
    });
  }

  /** For forecasts, which go out of date: never use or keep a copy the browser saved. */
  var ALWAYS_FRESH = { cache: "no-store" };

  function apiPoints(lat, lon) {
    var q =
      "lat=" + encodeURIComponent(String(lat)) + "&lon=" + encodeURIComponent(String(lon));
    return apiFetchJson(apiUrl("api/points.php?" + q), ALWAYS_FRESH);
  }

  function apiGeocode(params) {
    var parts = [];
    if (params.zip) parts.push("zip=" + encodeURIComponent(params.zip));
    if (params.city) parts.push("city=" + encodeURIComponent(params.city));
    if (params.state) parts.push("state=" + encodeURIComponent(params.state));
    return apiFetchJson(apiUrl("api/geocode.php?" + parts.join("&")));
  }

  function readPlaceFromForm(form) {
    var zipEl = form.querySelector('[name="zip"]');
    var cityEl = form.querySelector('[name="city"]');
    var stateEl = form.querySelector('[name="state"]');
    return {
      zip: zipEl ? String(zipEl.value).trim() : "",
      city: cityEl ? String(cityEl.value).trim() : "",
      state: stateEl ? String(stateEl.value).trim().toUpperCase() : "",
    };
  }

  function syncPlaceInputs(zip, city, state) {
    var zipIds = ["input-zip", "input-zip-hero"];
    var cityIds = ["input-city", "input-city-hero"];
    var stateIds = ["input-state", "input-state-hero"];
    for (var zi = 0; zi < zipIds.length; zi++) {
      var z = $(zipIds[zi]);
      if (z) z.value = zip;
    }
    for (var ci = 0; ci < cityIds.length; ci++) {
      var c = $(cityIds[ci]);
      if (c) c.value = city;
    }
    for (var si = 0; si < stateIds.length; si++) {
      var s = $(stateIds[si]);
      if (s) s.value = state;
    }
  }

  function saveLocation(data) {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          lat: roundCoord(data.lat),
          lon: roundCoord(data.lon),
          zip: data.zip || "",
          city: data.city || "",
          state: data.state || "",
        })
      );
    } catch (e) {
      /* private browsing / quota */
    }
  }

  function loadSavedLocation() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      var data = JSON.parse(raw);
      var lat = Number(data.lat);
      var lon = Number(data.lon);
      if (!isFinite(lat) || !isFinite(lon)) return null;
      return {
        lat: roundCoord(lat),
        lon: roundCoord(lon),
        zip: data.zip || "",
        city: data.city || "",
        state: data.state || "",
      };
    } catch (e) {
      return null;
    }
  }

  function apiNws(url) {
    return apiFetchJson(apiUrl("api/nws.php?url=" + encodeURIComponent(url)), ALWAYS_FRESH);
  }

  function formatShortTime(iso) {
    try {
      var d = new Date(iso);
      if (isNaN(d.getTime())) return iso;
      return d.toLocaleString(undefined, {
        weekday: "short",
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      });
    } catch (e) {
      return iso;
    }
  }

  function makeHourFormatter(timeZone) {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: timeZone,
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "numeric",
    });
  }

  function destroyGridCharts() {
    for (var i = 0; i < chartViews.length; i++) {
      if (chartViews[i].chart) chartViews[i].chart.destroy();
      chartViews[i].strips.forEach(function (strip) {
        strip.el.remove();
      });
      for (var j = 0; j < chartViews[i].series.length; j++) {
        chartViews[i].series[j].ring.remove();
      }
    }
    chartViews = [];
  }

  function hasNumericSeries(arr) {
    if (!arr || !arr.length) return false;
    for (var i = 0; i < arr.length; i++) {
      if (arr[i] != null && !isNaN(arr[i])) return true;
    }
    return false;
  }

  function setWrapVisible(id, vis) {
    var el = $(id);
    if (el) el.hidden = !vis;
  }

  var PX_PER_CHART_HOUR = 16;
  /** Space above each plot: a row for the dates, then room for labels on high values. */
  var DATE_ROOM = 18;
  var LABEL_ROOM = 18;
  /** The same for plots without number labels: just room for the selected hour's ring. */
  var RING_ROOM = 8;
  /** Extra space between the bars and the hours below them, for a strip of totals.
      Matches --strip-room in css/styles.css. */
  var STRIP_ROOM = 22;

  /** Chart.js option that is looked up again on every chart update. */
  function themeColor(name) {
    return function () {
      return BetterWeatherTheme.color(name);
    };
  }

  /** Dataset borderColor: each dataset names its color in colorVar. */
  function seriesColor(ctx) {
    return BetterWeatherTheme.color(ctx.dataset.colorVar);
  }

  /** Recolor in place: the canvases stay put, so the scroll position does too. */
  function recolorGridCharts() {
    for (var i = 0; i < chartViews.length; i++) {
      if (chartViews[i].chart) chartViews[i].chart.update("none");
    }
  }

  /**
   * Select an hour on every chart and legend. Only small elements move, so the
   * charts aren't redrawn while the pointer moves.
   */
  function selectHour(index, keepInView) {
    if (!chartHours.length) return;
    selectedHour = Math.max(0, Math.min(chartHours.length - 1, index));
    var when = hourFormatter.format(new Date(chartHours[selectedHour]));
    var slider = $("hour-slider");
    slider.value = String(selectedHour);
    slider.setAttribute("aria-valuetext", when);
    $("hour-when").textContent = when;

    var x = (selectedHour + 0.5) * PX_PER_CHART_HOUR;
    for (var i = 0; i < chartViews.length; i++) {
      var view = chartViews[i];
      if (view.marker) view.marker.style.transform = "translateX(" + x + "px)";
      for (var j = 0; j < view.series.length; j++) {
        var entry = view.series[j];
        var v = entry.dataset.data[selectedHour];
        var details = entry.dataset.details;
        entry.value.textContent = BetterWeatherLabels.formatValue(
          entry.dataset.valueFormat,
          v,
          details && details[selectedHour]
        );
        entry.ring.hidden = v == null || isNaN(v);
        if (!entry.ring.hidden) {
          entry.ring.style.transform =
            "translate(" + x + "px, " + entry.scale.getPixelForValue(v) + "px)";
        }
      }
      view.strips.forEach(selectBlock);
    }
    if (keepInView) scrollToHour(x);
  }

  /** Highlight the block that has the selected hour, and describe it in the legend. */
  function selectBlock(strip) {
    var selected = null;
    strip.blocks.forEach(function (block, i) {
      var isSelected = selectedHour >= block.from && selectedHour < block.to;
      if (isSelected) selected = block;
      if (strip.boxes[i]) strip.boxes[i].classList.toggle("block-strip__box--selected", isSelected);
    });
    strip.value.textContent = strip.legendText(selected);
  }

  function scrollToHour(x) {
    if (!chartViews.length) return;
    var width = Infinity;
    for (var i = 0; i < chartViews.length; i++) {
      width = Math.min(width, chartViews[i].scroller.clientWidth);
    }
    var scroller = chartViews[0].scroller;
    var margin = 24;
    if (x < scroller.scrollLeft + margin || x > scroller.scrollLeft + width - margin) {
      scroller.scrollLeft = x - width / 2;
      syncScroll(scroller);
    }
  }

  /** Scroll the other charts to match, noting where each was put for onChartScroll. */
  function syncScroll(source) {
    var left = source.scrollLeft;
    for (var i = 0; i < chartViews.length; i++) {
      var view = chartViews[i];
      if (view.scroller === source || Math.abs(view.scroller.scrollLeft - left) <= 1) continue;
      view.scroller.scrollLeft = left;
      view.syncedLeft = view.scroller.scrollLeft;
    }
  }

  /**
   * Scroll events arrive a frame late, so one caused by syncScroll would pull the
   * chart being swiped back to an old position. Only follow the user's scrolling.
   */
  function onChartScroll(e) {
    var scroller = e.currentTarget;
    for (var i = 0; i < chartViews.length; i++) {
      var view = chartViews[i];
      if (view.scroller !== scroller) continue;
      if (view.syncedLeft === scroller.scrollLeft) return;
      view.syncedLeft = null;
    }
    syncScroll(scroller);
  }

  function initHourSelection() {
    var pointerX = null;
    var pointerY = null;

    function selectAt(e) {
      var left = e.currentTarget.getBoundingClientRect().left;
      var index = Math.floor((e.clientX - left) / PX_PER_CHART_HOUR);
      if (index !== selectedHour) selectHour(index);
    }

    function onPointerMove(e) {
      /* Touch selects by tapping, so that swiping only scrolls */
      if (e.pointerType !== "mouse") return;
      /* Browsers repeat the last position when a chart scrolls under a still mouse */
      if (e.clientX === pointerX && e.clientY === pointerY) return;
      pointerX = e.clientX;
      pointerY = e.clientY;
      selectAt(e);
    }

    var plots = document.querySelectorAll(".chart-plot");
    for (var i = 0; i < plots.length; i++) {
      plots[i].addEventListener("pointermove", onPointerMove);
      plots[i].addEventListener("click", selectAt);
      plots[i].parentNode.addEventListener("scroll", onChartScroll, { passive: true });
    }
    $("hour-slider").addEventListener("input", function (e) {
      selectHour(Number(e.currentTarget.value), true);
    });
    $("btn-now").addEventListener("click", function () {
      selectHour(0, true);
    });
  }

  function gridLines() {
    return { color: themeColor("--border"), drawTicks: false };
  }

  function ordinalTickCallback(value) {
    return Number(value) === 0 ? "" : BetterWeatherLabels.formatValue("coverage", value);
  }

  /** Wind chart: padded max, snapped to 5 mph for clean ticks. */
  function windAxisMaxMph(speedArr, gustArr) {
    var m = 0;
    function consider(arr) {
      if (!arr || !arr.length) return;
      for (var i = 0; i < arr.length; i++) {
        var v = arr[i];
        if (v != null && !isNaN(v) && v > m) m = v;
      }
    }
    consider(speedArr);
    consider(gustArr);
    if (m <= 0) m = 15;
    var headroom = Math.max(10, Math.ceil(m * 0.22));
    var target = m + headroom;
    var rounded = Math.ceil(target / 5) * 5;
    return Math.max(rounded, 25);
  }

  /** Tick spacing that leaves room for each label on the short wind chart. */
  function windTickStep(maxMph) {
    if (maxMph > 60) return 20;
    return maxMph > 30 ? 10 : 5;
  }

  function isBar(dataset) {
    return dataset.type === "bar";
  }

  function makePointValueLabelsPlugin(labelEveryH) {
    return {
      id: "betterWeatherPointValueLabels",
      afterDatasetsDraw: function (chart) {
        var ctx = chart.ctx;
        ctx.save();
        ctx.font = '600 12px system-ui, "Outfit", sans-serif';
        ctx.textAlign = "center";
        ctx.lineWidth = 3;
        ctx.lineJoin = "round";
        ctx.strokeStyle = BetterWeatherTheme.color("--card");

        var columns = [];
        for (var i = 0; i < chart.data.labels.length; i += labelEveryH) {
          var column = [];
          for (var di = 0; di < chart.data.datasets.length; di++) {
            var ds = chart.data.datasets[di];
            var text = BetterWeatherLabels.formatLabel(ds.valueFormat, ds.data[i]);
            if (!text) continue;
            var point = chart.getDatasetMeta(di).data[i];
            column.push({
              text: text,
              x: point.x,
              y: point.y,
              width: ctx.measureText(text).width,
              colorVar: ds.colorVar,
            });
          }
          columns.push(column);
        }

        var area = chart.chartArea;
        var placed = BetterWeatherLabels.placeLabels(columns, {
          left: area.left,
          right: area.right,
          top: area.top - LABEL_ROOM,
          bottom: area.bottom,
        });
        for (var p = 0; p < placed.length; p++) {
          var label = placed[p];
          ctx.strokeText(label.text, label.x, label.baseline);
          ctx.fillStyle = BetterWeatherTheme.color(label.colorVar);
          ctx.fillText(label.text, label.x, label.baseline);
        }
        ctx.restore();
      },
    };
  }

  /** A short piece of a series line, drawn as it is on the chart. */
  function lineSample(dataset) {
    var SVG = "http://www.w3.org/2000/svg";
    var svg = document.createElementNS(SVG, "svg");
    svg.setAttribute("class", "stacked-charts__legend-line");
    var line = document.createElementNS(SVG, "line");
    line.setAttribute("x1", "2");
    line.setAttribute("x2", "28");
    line.setAttribute("y1", "2");
    line.setAttribute("y2", "2");
    line.style.stroke = "var(" + dataset.colorVar + ")";
    line.style.strokeDasharray = dataset.borderDash.join(" ");
    line.style.strokeLinecap = dataset.borderCapStyle;
    svg.appendChild(line);
    return svg;
  }

  function barSample(colorVar) {
    var sample = document.createElement("span");
    sample.className = "stacked-charts__legend-bar";
    sample.style.backgroundColor = "var(" + colorVar + ")";
    return sample;
  }

  /** Legend entry with a live value; returns the element that holds the value. */
  function addLegendEntry(ul, sample, label) {
    var li = document.createElement("li");
    li.className = "stacked-charts__legend-item";
    sample.setAttribute("aria-hidden", "true");
    var text = document.createElement("span");
    text.textContent = label + " ";
    var value = document.createElement("b");
    value.className = "stacked-charts__legend-value";
    text.appendChild(value);
    li.appendChild(sample);
    li.appendChild(text);
    ul.appendChild(li);
    return value;
  }

  function addSeriesLegend(ul, dataset) {
    var sample = isBar(dataset) ? barSample(dataset.colorVar) : lineSample(dataset);
    var value = addLegendEntry(ul, sample, dataset.label);
    /* Fixed room, so entries don't move around as values change */
    if (!isBar(dataset)) {
      value.classList.add("stacked-charts__legend-value--fixed");
      value.style.minWidth = BetterWeatherLabels.legendWidth(dataset.valueFormat) + "ch";
    }
    return value;
  }

  /**
   * What a strip of totals says.
   * @param {string} row - precipitation type, or "liquid"
   */
  function totalsText(row) {
    function total(block) {
      return BetterWeatherLabels.formatTotal(row, block, chartTimeZone);
    }
    return {
      name: "Totals",
      hasBox: function (block) {
        return block.inches > 0;
      },
      box: function (block, fits) {
        return BetterWeatherLabels.formatBlockLabel(row, block.inches, fits);
      },
      spoken: function (block) {
        return total(block) + ", from " + hourFormatter.format(new Date(block.startMs));
      },
      legend: function (block) {
        var text = block && block.inches > 0 ? total(block) : "";
        if (row !== "liquid") return text && "· " + text;
        return text || (block ? "None" : "–");
      },
    };
  }

  /** What a hazard's strip says. */
  function hazardText(type, hourStarts) {
    var name = BetterWeatherLabels.formatHazard(type);
    return {
      name: name,
      hasBox: function () {
        return true;
      },
      box: function (block, fits) {
        return BetterWeatherLabels.formatHazardBlock(type, block, fits);
      },
      spoken: function (block) {
        /* The end of the last hour, which can be the end of the timeline */
        var endMs = hourStarts[block.to - 1] + 3600000;
        return (
          (BetterWeatherLabels.formatHazardCoverage(block) || name) + ", " +
          hourFormatter.format(new Date(hourStarts[block.from])) + " to " +
          hourFormatter.format(new Date(endMs))
        );
      },
      legend: BetterWeatherLabels.formatHazardCoverage,
    };
  }

  /**
   * One box per block, over the hours it covers.
   * @param {object} text - from totalsText or hazardText
   * @param {HTMLElement} value - legend element for the selected block
   */
  function addBlockStrip(plot, blocks, value, text) {
    var ul = document.createElement("ul");
    ul.className = "block-strip";
    ul.setAttribute("aria-label", text.name);
    plot.appendChild(ul);
    var boxes = blocks.map(function (block) {
      if (!text.hasBox(block)) return null;
      var box = document.createElement("li");
      box.className = "block-strip__box";
      /* Less a pixel at each side, for a gap between neighbors */
      box.style.left = block.from * PX_PER_CHART_HOUR + 1 + "px";
      box.style.width = (block.to - block.from) * PX_PER_CHART_HOUR - 2 + "px";
      var label = document.createElement("span");
      label.className = "block-strip__label";
      label.setAttribute("aria-hidden", "true");
      box.appendChild(label);
      ul.appendChild(box);
      label.textContent = text.box(block, function (candidate) {
        label.textContent = candidate;
        return label.offsetWidth <= box.clientWidth;
      });
      var spoken = document.createElement("span");
      spoken.className = "sr-only";
      spoken.textContent = text.spoken(block);
      box.appendChild(spoken);
      return box;
    });
    return { el: ul, blocks: blocks, boxes: boxes, value: value, legendText: text.legend };
  }

  function fillAxis(el, scale) {
    el.innerHTML = "";
    if (!scale) return;
    for (var i = 0; i < scale.ticks.length; i++) {
      var tick = document.createElement("span");
      tick.textContent = scale.ticks[i].label;
      tick.style.top = scale.getPixelForTick(i) + "px";
      el.appendChild(tick);
    }
  }

  var LINE_PATTERNS = {
    solid: { borderDash: [], borderCapStyle: "butt" },
    dashed: { borderDash: [8, 5], borderCapStyle: "butt" },
    dotted: { borderDash: [0, 6], borderCapStyle: "round" },
    dashDot: { borderDash: [9, 6, 0, 6], borderCapStyle: "round" },
  };

  /**
   * @param {string} colorName - matches a --series-* custom property
   * @param {string} pattern - key of LINE_PATTERNS
   * @param {string} valueFormat - a BetterWeatherLabels format
   */
  function lineSeries(label, data, colorName, pattern, valueFormat, extra) {
    return Object.assign(
      {
        type: "line",
        label: label,
        data: data,
        colorVar: "--series-" + colorName,
        valueFormat: valueFormat,
        borderColor: seriesColor,
        pointBackgroundColor: seriesColor,
        pointBorderWidth: 0,
        spanGaps: true,
        clip: false,
      },
      LINE_PATTERNS[pattern],
      extra
    );
  }

  /**
   * One bar per hour, as tall as the likelihood.
   * @param {string[]} [details] - NWS coverage to add to each hour's legend value
   */
  function likelihoodSeries(label, data, colorName, details) {
    return {
      type: "bar",
      label: label,
      data: data,
      colorVar: "--series-" + colorName,
      valueFormat: "coverage",
      details: details,
      backgroundColor: seriesColor,
      categoryPercentage: 1,
      barPercentage: 0.8,
    };
  }

  /** Value scale: gridlines only, since fillAxis writes the numbers beside the scroller. */
  function valueScale(options, ticks) {
    return Object.assign(
      {
        type: "linear",
        grid: gridLines(),
        border: { display: false },
        ticks: Object.assign({ display: false, maxTicksLimit: 6 }, ticks),
      },
      options
    );
  }

  function coverageScale() {
    return valueScale({ min: 0, max: 4 }, { stepSize: 1, callback: ordinalTickCallback });
  }

  /** Rows of the precipitation panel, by type. The type is also the row's key in index.html. */
  var PRECIPITATION_ROWS = {
    rain: { label: "Rain", colorName: "rain-coverage" },
    snow: { label: "Snow", colorName: "snow" },
    freezingRain: { label: "Freezing rain", colorName: "freezing-rain" },
    sleet: { label: "Sleet", colorName: "sleet" },
  };

  function buildGridCharts(pointsData, timeline) {
    /* A background refresh keeps the selected time, whose index may have moved */
    var isRefresh = chartHours.length > 0;
    var keepMs = isRefresh && selectedHour > 0 ? chartHours[selectedHour] : null;
    destroyGridCharts();
    chartHours = [];

    if (
      typeof Chart === "undefined" ||
      typeof BetterWeatherGrid === "undefined" ||
      typeof BetterWeatherChartPlugins === "undefined" ||
      typeof BetterWeatherLabels === "undefined" ||
      typeof BetterWeatherTheme === "undefined"
    ) {
      showStatus("Chart scripts failed to load.", "error");
      return false;
    }

    var tz = (pointsData.properties && pointsData.properties.timeZone) || "UTC";
    var coords = pointsData.geometry && pointsData.geometry.coordinates;
    var lon = coords ? coords[0] : 0;
    var lat = coords ? coords[1] : 0;
    var hourStarts = timeline.hourStarts;
    chartTimeZone = tz;
    hourFormatter = makeHourFormatter(tz);

    if (!hourStarts.length) {
      showStatus("No hourly grid data returned for this location.", "error");
      return false;
    }

    var n = hourStarts.length;
    var stackedEl = $("stacked-charts");
    stackedEl.style.setProperty("--chart-plot-width", n * PX_PER_CHART_HOUR + "px");

    var labelEveryH = n > 144 ? 6 : 3;
    var hourLabels = hourStarts.map(function (ms, i) {
      return i % labelEveryH === 0 ? BetterWeatherLabels.formatHour(ms, tz) : "";
    });
    var nights = BetterWeatherChartPlugins.nightBands(hourStarts, lat, lon);
    var dateStrip = BetterWeatherChartPlugins.createDateStripPlugin(hourStarts, tz);
    var totals = BetterWeatherGrid.precipitationTotals(timeline);
    var pointValueLabels = makePointValueLabelsPlugin(labelEveryH);

    function pointRadius(ctx) {
      return ctx.dataIndex % labelEveryH === 0 ? 3 : 0;
    }

    function drawNights(el, area) {
      el.innerHTML = "";
      el.style.top = area.top + "px";
      el.style.height = area.height + "px";
      for (var i = 0; i < nights.length; i++) {
        var band = document.createElement("span");
        band.style.left = nights[i].start * PX_PER_CHART_HOUR + "px";
        band.style.width = (nights[i].end - nights[i].start) * PX_PER_CHART_HOUR + "px";
        el.appendChild(band);
      }
    }

    /**
     * @param {string} key - panel letter or precipitation type in index.html
     * @param {object} yScale
     * @param {object[]} [extraPlugins] - drawn under the number labels
     */
    function addChart(key, datasets, yScale, extraPlugins) {
      var panel = $("wrap-panel-" + key);
      var isPrecipitation = key in PRECIPITATION_ROWS;
      var topRoom = isPrecipitation ? RING_ROOM : LABEL_ROOM;
      var blocks = totals[key];
      /* Makes the row taller by STRIP_ROOM, so set it before the chart is measured */
      if (isPrecipitation) panel.classList.toggle("precipitation-row--totals", !!blocks);
      var chart = new Chart($("chart-panel-" + key), {
        type: "line",
        data: { labels: hourLabels, datasets: datasets },
        plugins: [dateStrip].concat(extraPlugins || [], pointValueLabels),
        options: {
          animation: false,
          responsive: true,
          maintainAspectRatio: false,
          events: [],
          pointRadius: pointRadius,
          layout: { autoPadding: false, padding: { top: DATE_ROOM + topRoom, bottom: 4 } },
          plugins: { legend: { display: false }, tooltip: { enabled: false } },
          scales: {
            x: {
              /* Each hour is a cell, with its point in the middle */
              offset: true,
              grid: {
                color: themeColor("--border"),
                drawOnChartArea: false,
                offset: false,
                /* Long invisible ticks move the hours down, to make room for the totals */
                tickLength: blocks ? 8 + STRIP_ROOM : 8,
                tickColor: blocks ? "transparent" : themeColor("--border"),
              },
              border: { color: themeColor("--border") },
              ticks: {
                autoSkip: false,
                maxRotation: 0,
                align: "inner",
                color: themeColor("--text-muted"),
                font: { size: 12, family: 'system-ui, "Outfit", sans-serif' },
                callback: function (_val, i) {
                  return hourLabels[i];
                },
              },
            },
            y: yScale,
          },
        },
      });

      var plot = panel.querySelector(".chart-plot");
      var marker = panel.querySelector(".chart-marker");
      marker.style.top = chart.chartArea.top + "px";
      marker.style.height = chart.chartArea.height + "px";
      drawNights(panel.querySelector(".chart-night"), chart.chartArea);
      fillAxis(panel.querySelector(".chart-axis"), chart.scales.y);

      var legend = $("legend-panel-" + key);
      legend.innerHTML = "";
      var view = {
        chart: chart,
        scroller: plot.parentNode,
        marker: marker,
        syncedLeft: null,
        strips: [],
        series: datasets.map(function (dataset) {
          var ring = document.createElement("div");
          ring.className = "chart-ring";
          plot.appendChild(ring);
          return {
            dataset: dataset,
            scale: chart.scales.y,
            value: addSeriesLegend(legend, dataset),
            ring: ring,
          };
        }),
      };
      if (blocks) {
        var total = document.createElement("b");
        total.className = "stacked-charts__legend-value stacked-charts__legend-value--total";
        view.series[0].value.after(" ", total);
        var strip = addBlockStrip(plot, blocks, total, totalsText(key));
        strip.el.style.top = chart.chartArea.bottom + 5 + "px";
        view.strips.push(strip);
      }
      chartViews.push(view);
    }

    /** The liquid total's own row, which has no chart. */
    function addLiquidRow(blocks) {
      var legend = $("legend-panel-liquid");
      legend.innerHTML = "";
      var value = addLegendEntry(
        legend,
        barSample("--text-muted"),
        "Liquid total, with snow and ice melted"
      );
      value.classList.add("stacked-charts__legend-value--total");
      var plot = $("wrap-panel-liquid").querySelector(".chart-plot");
      chartViews.push({
        scroller: plot.parentNode,
        syncedLeft: null,
        series: [],
        strips: [addBlockStrip(plot, blocks, value, totalsText("liquid"))],
      });
    }

    /** One line per hazard, all in one scroller, with the hours below them. */
    function addHazards(rows) {
      var lines = $("hazard-lines");
      lines.innerHTML = "";
      var strips = rows.map(function (row) {
        var line = document.createElement("div");
        line.className = "hazard-line";
        var name = document.createElement("p");
        name.className = "hazard-line__name";
        name.textContent = BetterWeatherLabels.formatHazard(row.type) + " ";
        var value = document.createElement("b");
        value.className = "stacked-charts__legend-value";
        name.appendChild(value);
        line.appendChild(name);
        lines.appendChild(line);
        return addBlockStrip(line, row.blocks, value, hazardText(row.type, hourStarts));
      });

      var hours = $("hazard-hours");
      hours.innerHTML = "";
      hourLabels.forEach(function (text, i) {
        if (!text) return;
        var label = document.createElement("span");
        label.textContent = text;
        label.style.left = (i + 0.5) * PX_PER_CHART_HOUR + "px";
        /* As on the charts: centered, except that the ends stay inside the timeline */
        var shift = i === 0 ? 0 : i === n - 1 ? -100 : -50;
        label.style.transform = "translateX(" + shift + "%)";
        hours.appendChild(label);
      });

      var plot = lines.parentNode;
      chartViews.push({
        scroller: plot.parentNode,
        marker: plot.querySelector(".chart-marker"),
        syncedLeft: null,
        series: [],
        strips: strips,
      });
    }

    var wx = timeline.weather || [];
    function wxSeries(kind) {
      return wx.map(function (w) {
        return w[kind];
      });
    }
    var thunder = BetterWeatherGrid.thunderLine(timeline);
    var hasThunder = hasNumericSeries(thunder);
    var showA =
      hasNumericSeries(timeline.temperatureF) ||
      hasNumericSeries(timeline.dewpointF) ||
      hasNumericSeries(timeline.windChillF);
    var showB = hasNumericSeries(timeline.windMph) || hasNumericSeries(timeline.gustMph);
    var showC =
      hasNumericSeries(timeline.relativeHumidity) ||
      hasNumericSeries(timeline.pop) ||
      hasNumericSeries(timeline.skyCover) ||
      hasThunder;
    var types = BetterWeatherGrid.precipitationTypes(wx);
    var hazards = BetterWeatherGrid.hazardRows(wx);

    setWrapVisible("wrap-panel-a", showA);
    setWrapVisible("wrap-panel-b", showB);
    setWrapVisible("wrap-panel-c", showC);
    setWrapVisible("label-thunder", hasThunder);
    $("chart-panel-c").setAttribute(
      "aria-label",
      "Humidity, precipitation chance" + (hasThunder ? ", sky and thunder" : " and sky") + " chart"
    );
    var hasPrecipitationRows = types.length > 0 || !!totals.liquid;
    /* Hail is listed with the hazards, but a forecast with hail isn't dry */
    var hasHail = hazards.some(function (row) {
      return row.type === "hail";
    });
    var isDry = timeline.hasWeather && !hasPrecipitationRows && !hasHail;
    setWrapVisible("wrap-precipitation", hasPrecipitationRows || isDry);
    setWrapVisible("precipitation-none", isDry);
    setWrapVisible("wrap-panel-liquid", !!totals.liquid);
    Object.keys(PRECIPITATION_ROWS).forEach(function (type) {
      setWrapVisible("wrap-panel-" + type, types.indexOf(type) >= 0);
    });

    setWrapVisible("wrap-hazards", hazards.length > 0);

    if (!showA && !showB && !showC && !types.length && !totals.liquid && !hazards.length) {
      showStatus("Grid forecast has no plottable data.", "error");
      return false;
    }

    /* Every chart gets the wider axis, so that their hours still line up */
    stackedEl.classList.toggle("stacked-charts--named-levels", types.length > 0);

    if (showA) {
      addChart(
        "a",
        [
          lineSeries("Temperature", timeline.temperatureF, "temperature", "solid", "temperature", {
            tension: 0.2,
          }),
          lineSeries("Dewpoint", timeline.dewpointF, "dewpoint", "dashed", "temperature", {
            tension: 0.2,
          }),
          lineSeries("Wind chill", timeline.windChillF, "wind-chill", "dotted", "temperature", {
            tension: 0.2,
          }),
        ],
        valueScale()
      );
    }

    if (showB) {
      var windYMax = windAxisMaxMph(timeline.windMph, timeline.gustMph);
      addChart(
        "b",
        [
          lineSeries("Wind speed", timeline.windMph, "wind-speed", "solid", "speed", {
            tension: 0.2,
          }),
          lineSeries("Wind gust", timeline.gustMph, "wind-gust", "dashed", "speed", {
            tension: 0.2,
          }),
        ],
        valueScale(
          { min: 0, max: windYMax },
          { stepSize: windTickStep(windYMax), includeBounds: false }
        ),
        [
          BetterWeatherChartPlugins.createWindVectorPlugin(
            hourStarts,
            timeline.windDirectionDeg,
            timeline.windMph,
            0
          ),
        ]
      );
    }

    if (showC) {
      var percentages = [
        lineSeries("Relative humidity", timeline.relativeHumidity, "humidity", "dashed", "percent", {
          tension: 0.2,
        }),
        lineSeries("Precip chance", timeline.pop, "precip-chance", "solid", "percent", {
          stepped: true,
        }),
        lineSeries("Sky cover", timeline.skyCover, "sky-cover", "dotted", "percent", {
          tension: 0.15,
        }),
      ];
      if (hasThunder) {
        percentages.push(
          lineSeries("Thunder", thunder, "thunder", "dashDot", "percent", { tension: 0.15 })
        );
      }
      addChart("c", percentages, valueScale({ min: 0, max: 100 }, { stepSize: 25 }));
    }

    types.forEach(function (type) {
      var row = PRECIPITATION_ROWS[type];
      var details = wx.map(function (w) {
        return w.details[type];
      });
      addChart(
        type,
        [likelihoodSeries(row.label, wxSeries(type), row.colorName, details)],
        coverageScale()
      );
    });
    if (totals.liquid) addLiquidRow(totals.liquid);
    if (hazards.length) addHazards(hazards);

    chartHours = hourStarts;
    $("hour-slider").max = String(n - 1);
    var kept = keepMs == null ? 0 : hourStarts.indexOf(keepMs);
    syncScroll(chartViews[0].scroller);
    /* Leave the scroll position alone unless this is a new place or the hour is gone */
    selectHour(kept, !isRefresh || kept < 0);
    return true;
  }

  var WX_SVG =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">';
  var WEATHER_ICON_HTML = {
    default: WX_SVG + "<path d=\"M18 10h-1.26A8 8 0 1 0 9 20h9a5 5 0 0 0 0-10z\"/></svg>",
    clear:
      WX_SVG +
      "<circle cx=\"12\" cy=\"12\" r=\"3.5\"/><path d=\"M12 1.5V4M12 20v2.5M4.5 4.5l1.75 1.75M17.75 17.75l1.75 1.75M1.5 12H4M20 12h2.5M6.25 17.75l-1.75 1.75M19.5 5.5l-1.75 1.75\"/></svg>",
    clearNight:
      WX_SVG +
      "<path d=\"M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z\"/></svg>",
    partly:
      WX_SVG +
      "<path d=\"M18 11h-1.2a5 5 0 0 0-9.7 1.5A4 4 0 0 0 8 19h10a3 3 0 0 0 .1-6z\"/><path d=\"M12 2v1.5M9 4.5l1 .75M15 4.5l-1 .75\"/></svg>",
    partlyNight:
      WX_SVG +
      "<path d=\"M18 11h-1.2a5 5 0 0 0-9.7 1.5A4 4 0 0 0 8 19h10a3 3 0 0 0 .1-6z\"/><path d=\"M21 5.2A3.6 3.6 0 1 1 17 1.2 2.8 2.8 0 0 0 21 5.2z\"/></svg>",
    cloudy:
      WX_SVG + "<path d=\"M18 10h-1.26A8 8 0 1 0 9 20h9a5 5 0 0 0 0-10z\"/></svg>",
    fog:
      WX_SVG +
      "<path d=\"M4 14h16M4 18h12M6 10h10\" opacity=\".85\"/></svg>",
    rain:
      WX_SVG +
      "<path d=\"M16 13h1.2a4 4 0 0 0 .1-8 6 6 0 0 0-11.7 2A4 4 0 0 0 8 17h2\"/><path d=\"M11 18v3M8 19v2M14 19v2\"/></svg>",
    drizzle:
      WX_SVG +
      "<path d=\"M17 12h.8a3 3 0 0 0 .1-6 5 5 0 0 0-9.8 1.5A3 3 0 0 0 9 16h1.5\"/><path d=\"M10 17v1.5M12.5 17.5v1.5M15 17v1.5\"/></svg>",
    snow:
      WX_SVG +
      "<g transform=\"translate(0 1.4)\"><path d=\"M16 12h1.2a4 4 0 0 0 .1-8 6 6 0 0 0-11.7 2A4 4 0 0 0 8 16h1\"/><path d=\"M12 17v3.5M9.8 18.8l4.4 2.2M14.2 18.8l-4.4 2.2\"/></g></svg>",
    mix:
      WX_SVG +
      "<g transform=\"translate(0 1.5)\"><path d=\"M16 12h1.2a4 4 0 0 0 .1-8 6 6 0 0 0-11.4 1.8A4 4 0 0 0 8 16h2\"/><path d=\"M11 17v2.5M13.5 18l-1 1.7\"/></g></svg>",
    thunder:
      WX_SVG +
      "<g transform=\"translate(2 2.05) scale(.87)\" stroke-width=\"1.9\"><path d=\"M16 11h1.2a4 4 0 0 0 .1-8 6 6 0 0 0-11.7 2A4 4 0 0 0 8 15h3l-2 4h4l-2.5 5\"/></g></svg>",
    wind:
      WX_SVG +
      "<path d=\"M3 8h8a3 3 0 1 0-3-3M5 12h11a3 3 0 1 1-3 3M7 16h6\"/></svg>",
    cold:
      WX_SVG +
      "<path d=\"M14 3v10.5a4 4 0 1 1-4 0V3\"/><path d=\"M10 7h4M10 10h4\"/></svg>",
    hot:
      WX_SVG +
      "<path d=\"M14 3v10.5a4 4 0 1 1-4 0V3\"/><path d=\"M10 5h4M10 8h4M10 11h4\"/></svg>",
  };

  function periodWeatherIconSvg(p) {
    var k = BetterWeatherPeriodIcon.classify(p);
    return WEATHER_ICON_HTML[k] || WEATHER_ICON_HTML.default;
  }

  function setLocationUiCompact(isCompact) {
    $("section-location-hero").hidden = isCompact;
    $("location-summary").hidden = !isCompact;
    $("btn-change-location").hidden = !isCompact;
  }

  function renderPeriodCards(container, forecastGeo) {
    container.innerHTML = "";
    var props = forecastGeo.properties || {};
    var periods = props.periods || [];
    for (var i = 0; i < periods.length; i++) {
      var p = periods[i];
      var card = document.createElement("article");
      card.className = "period-card";
      var isNight =
        typeof p.isDaytime === "boolean"
          ? !p.isDaytime
          : (p.name || "").toLowerCase().indexOf("night") >= 0;
      if (isNight) card.classList.add("period-card--night");
      card.setAttribute("role", "listitem");

      var head = document.createElement("div");
      head.className = "period-card__head";

      var iconWrap = document.createElement("span");
      iconWrap.className = "period-card__icon-wrap";
      iconWrap.setAttribute("aria-hidden", "true");
      iconWrap.innerHTML = periodWeatherIconSvg(p);
      head.appendChild(iconWrap);

      var headText = document.createElement("div");
      headText.className = "period-card__head-text";

      var name = document.createElement("p");
      name.className = "period-card__name";
      name.textContent = p.name || "Period";

      var tempRow = document.createElement("div");
      tempRow.className = "period-card__temp-row";
      var temp = document.createElement("p");
      temp.className = "period-card__temp";
      var unit = p.temperatureUnit || "F";
      temp.textContent =
        typeof p.temperature === "number"
          ? p.temperature + "°" + unit
          : "—";
      tempRow.appendChild(temp);

      headText.appendChild(name);
      headText.appendChild(tempRow);
      head.appendChild(headText);
      card.appendChild(head);

      var short = document.createElement("p");
      short.className = "period-card__short";
      short.textContent = p.shortForecast || p.detailedForecast || "";

      /* Filled in by showRecords; there from the start so the cards don't grow */
      var record = document.createElement("p");
      record.className = "period-card__record";

      card.appendChild(short);
      card.appendChild(record);
      container.appendChild(card);
    }
  }

  function acisRequest(method, params) {
    return fetch("https://data.rcc-acis.org/" + method, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(params),
      signal: AbortSignal.timeout(30000),
    }).then(function (res) {
      if (!res.ok) throw new Error("Climate records request failed");
      return res.json();
    });
  }

  /** localStorage, or null if the browser blocks it. */
  function recordsStorage() {
    try {
      return localStorage;
    } catch (e) {
      return null;
    }
  }

  /** The last records request, reused while the place and dates stay the same. */
  var recordsKey = "";
  var recordsPromise = null;

  /** Add record highs and lows to the period cards. The forecast is fine without them. */
  function showRecords(lat, lon, gridGeo, forecastGeo) {
    var periods = (forecastGeo.properties || {}).periods || [];
    var section = $("section-periods");
    var source = $("records-source");
    var lines = $("period-strip").querySelectorAll(".period-card__record");
    var elevation = (gridGeo.properties || {}).elevation;
    var hasMeters = elevation && typeof elevation.value === "number";
    var place = { lat: lat, lon: lon, feet: hasMeters ? elevation.value * 3.28084 : null };

    /* The last period's date changes once a day, when the forecast adds a new date */
    var last = periods[periods.length - 1];
    var key = [lat, lon, last && last.endTime.slice(0, 10)].join();
    var isNew = key !== recordsKey;
    /* A refresh reuses records that have loaded, so it has nothing to animate */
    var isWaiting = isNew || section.classList.contains("records-loading");

    function show(records, isFadingIn) {
      function setText(el, text) {
        if (el.textContent === text) return;
        el.textContent = text;
        el.classList.toggle("records-fade-in", isFadingIn);
      }
      periods.forEach(function (period, i) {
        var record = BetterWeatherRecords.describe(period, records);
        setText(lines[i], record ? record.text : "");
        lines[i].classList.toggle("period-card__record--near", !!record && record.near);
      });
      setText(source, BetterWeatherRecords.describeSource(records));
    }

    if (isNew) source.textContent = "";
    var storage = recordsStorage();
    var saved = BetterWeatherRecords.loadSaved(place, periods, storage);
    if (saved) show(saved, false);
    if (isNew) {
      section.classList.add("records-loading");
      recordsKey = key;
      recordsPromise = BetterWeatherRecords.load(acisRequest, place, periods, storage);
    }
    var promise = recordsPromise;
    promise
      .then(function (records) {
        if (key === recordsKey && records) show(records, isWaiting);
      })
      .catch(function (err) {
        console.warn(err);
        /* Try again on the next refresh */
        if (key === recordsKey) recordsKey = "";
      });
    promise.catch(function () {}).then(function () {
      if (promise === recordsPromise) section.classList.remove("records-loading");
    });
  }

  function updateLocationReadout(pointsData) {
    var props = pointsData.properties || {};
    var rel = props.relativeLocation;
    var city = "";
    var state = "";
    if (rel && rel.properties) {
      city = rel.properties.city || "";
      state = rel.properties.state || "";
    }
    var line = [city, state].filter(Boolean).join(", ") || "Forecast loaded";
    var el = $("location-summary");
    if (el) el.textContent = line;
    var heroRead = $("location-readout-hero");
    if (heroRead) heroRead.textContent = line;
  }

  function showSections(show) {
    var chart = $("section-chart");
    var periods = $("section-periods");
    if (chart) chart.hidden = !show;
    if (periods) periods.hidden = !show;
  }

  function hideSections() {
    showSections(false);
  }

  function setChartLoadingUi(loading) {
    var secChart = $("section-chart");
    var skel = $("chart-skeleton");
    var well = $("chart-well");
    if (loading) {
      if (secChart) secChart.hidden = false;
      if (skel) skel.hidden = false;
      if (well) well.hidden = true;
    } else {
      if (skel) skel.hidden = true;
    }
  }

  function setDiscussionVisible(vis) {
    var sec = $("section-discussion");
    if (sec) sec.hidden = !vis;
  }

  function setDiscussionStatus(message, kind) {
    var el = $("discussion-status");
    if (!el) return;
    if (!message) {
      el.hidden = true;
      el.textContent = "";
      el.className = "discussion-status";
      el.setAttribute("role", "status");
      return;
    }
    el.hidden = false;
    el.textContent = message;
    el.className = "discussion-status";
    if (kind === "loading") el.classList.add("discussion-status--loading");
    if (kind === "error") el.classList.add("discussion-status--error");
    el.setAttribute("role", kind === "error" ? "alert" : "status");
  }

  function clearDiscussionUi() {
    var meta = $("discussion-meta");
    var secs = $("discussion-sections");
    var raw = $("discussion-raw");
    if (meta) meta.hidden = true;
    if (secs) {
      secs.hidden = true;
      secs.innerHTML = "";
    }
    if (raw) {
      raw.hidden = true;
      raw.textContent = "";
    }
    setDiscussionStatus("", "");
  }

  function wfoFromPoints(pointsData) {
    var props = (pointsData && pointsData.properties) || {};
    var cwa = props.cwa;
    if (cwa && typeof cwa === "string") return cwa.toUpperCase();
    var fo = props.forecastOffice;
    if (fo && typeof fo === "string") {
      var m = fo.match(/\/offices\/([A-Z0-9]{3,4})\/?$/i);
      if (m && m[1]) return String(m[1]).toUpperCase();
    }
    return "";
  }

  /** NWS /products/{id} returns flat JSON-LD; grid GeoJSON uses properties. */
  function afdProductFields(afdProduct) {
    if (!afdProduct) return {};
    var nested = afdProduct.properties;
    if (nested && typeof nested === "object" && (nested.productText || nested.issuanceTime)) {
      return nested;
    }
    return afdProduct;
  }

  /** Discussion text comes from outside, so it is only ever added as text. */
  function renderDiscussionText(container, text) {
    container.textContent = "";
    var list = null;
    BetterWeatherDiscussion.parse(text).forEach(function (block) {
      if (block.type === "bullet") {
        if (!list) {
          list = document.createElement("ul");
          list.className = "discussion-list";
          container.appendChild(list);
        }
        var item = document.createElement("li");
        item.style.setProperty("--level", block.level);
        var marker = document.createElement("span");
        marker.className = "discussion-list__marker";
        marker.textContent = block.marker + " ";
        var itemText = document.createElement("span");
        itemText.textContent = block.text;
        item.appendChild(marker);
        item.appendChild(itemText);
        list.appendChild(item);
        return;
      }
      list = null;
      var isTable = block.type === "preformatted";
      var el = document.createElement(isTable ? "pre" : "p");
      el.textContent = block.text;
      /* Lets the keyboard scroll a wide table */
      if (isTable) el.tabIndex = 0;
      container.appendChild(el);
    });
  }

  function renderAfd(pointsData, afdProduct) {
    var sec = $("section-discussion");
    if (!sec) return;

    var meta = $("discussion-meta");
    var sectionsEl = $("discussion-sections");
    var rawEl = $("discussion-raw");

    var fields = afdProductFields(afdProduct);
    var issued = fields.issuanceTime || fields.issueTime || "";
    var text = fields.productText || "";

    var wfo = wfoFromPoints(pointsData) || fields.office || fields.issuingOffice || "";
    var metaParts = [wfo, issued && "Issued " + formatShortTime(issued)].filter(Boolean);
    if (meta) {
      meta.textContent = metaParts.join(" · ");
      meta.hidden = !metaParts.length;
    }

    var sections = BetterWeatherDiscussion.parseSections(text);
    if (sectionsEl) sectionsEl.innerHTML = "";

    if (sections && sections.length && sectionsEl) {
      for (var i = 0; i < sections.length; i++) {
        var s = sections[i];
        var details = document.createElement("details");
        details.className = "discussion-section";
        if (i < 2) details.open = true;

        var summary = document.createElement("summary");

        var t = document.createElement("span");
        t.className = "discussion-section__title";
        t.textContent = s.title;

        var hint = document.createElement("span");
        hint.className = "discussion-section__hint";
        hint.textContent = i < 2 ? "Hide" : "Show";

        summary.appendChild(t);
        summary.appendChild(hint);

        details.addEventListener("toggle", function (e) {
          var d = e.currentTarget;
          if (!d) return;
          var sm = d.querySelector("summary .discussion-section__hint");
          if (sm) sm.textContent = d.open ? "Hide" : "Show";
        });

        var body = document.createElement("div");
        body.className = "discussion-section__body discussion-text";
        renderDiscussionText(body, s.body);

        details.appendChild(summary);
        details.appendChild(body);
        sectionsEl.appendChild(details);
      }

      sectionsEl.hidden = false;
      if (rawEl) rawEl.hidden = true;
      setDiscussionStatus("", "");
      return;
    }

    // Fallback: raw text
    if (rawEl) {
      renderDiscussionText(rawEl, text);
      rawEl.hidden = false;
    }
    if (sectionsEl) sectionsEl.hidden = true;
    setDiscussionStatus("", "");
  }

  function loadAfdForPoints(pointsData) {
    var wfo = wfoFromPoints(pointsData);
    if (!wfo) return Promise.reject(new Error("No forecast office found for this location"));

    var listUrl =
      "https://api.weather.gov/products/types/AFD/locations/" +
      encodeURIComponent(wfo);

    return apiNws(listUrl).then(function (listData) {
      var graph = (listData && listData["@graph"]) || (listData && listData.graph) || [];
      if (!graph || !graph.length) throw new Error("No AFD products found for this office");

      var best = null;
      for (var i = 0; i < graph.length; i++) {
        var it = graph[i] || {};
        var t = it.issuanceTime || it.issueTime || "";
        var d = t ? new Date(t) : null;
        var ms = d && !isNaN(d.getTime()) ? d.getTime() : 0;
        if (!best || ms > best.ms) {
          var idAny = it.id || it["@id"] || "";
          best = { ms: ms, idAny: idAny, issuanceTime: t };
        }
      }
      if (!best || !best.idAny) throw new Error("Could not determine latest AFD product id");

      var idStr = String(best.idAny);
      var m = idStr.match(/\/products\/([^/?#]+)(?:[?#].*)?$/);
      var productId = m && m[1] ? m[1] : idStr;
      var productUrl = "https://api.weather.gov/products/" + encodeURIComponent(productId);
      return apiNws(productUrl);
    });
  }

  function loadForecast(lat, lon, options) {
    options = options || {};
    var isBackground = !!options.background;

    lat = roundCoord(lat);
    lon = roundCoord(lon);
    activeLat = lat;
    activeLon = lon;
    forecastLoadInFlight = true;
    var thisLoad = ++latestLoad;
    function isOutdated() {
      return thisLoad !== latestLoad;
    }

    var mainEl = $("main");
    if (mainEl) mainEl.setAttribute("aria-busy", "true");

    var secPeriods = $("section-periods");
    if (isBackground) {
      setStatus("status-banner", "Updating forecast…", "loading");
    } else {
      setLoading(true);
      showStatus("Loading forecast…", "loading");
      destroyGridCharts();
      chartHours = [];
      if (secPeriods) secPeriods.hidden = true;
      setChartLoadingUi(true);
      setDiscussionVisible(true);
      clearDiscussionUi();
      setDiscussionStatus("Loading forecast discussion…", "loading");
    }

    return apiPoints(lat, lon)
      .then(function (pointsData) {
        if (isOutdated()) return null;
        updateLocationReadout(pointsData);
        var props = pointsData.properties || {};
        var gridUrl = props.forecastGridData;
        var forecastUrl = props.forecast;
        if (!gridUrl || !forecastUrl) {
          throw new Error("Missing forecastGridData or forecast URL in NWS response");
        }

        loadAfdForPoints(pointsData)
          .then(function (afdProduct) {
            if (!isOutdated()) renderAfd(pointsData, afdProduct);
          })
          .catch(function (err) {
            console.warn(err);
            /* A refresh that fails leaves the discussion that is already there */
            if (isOutdated() || (isBackground && !$("discussion-meta").hidden)) return;
            setDiscussionStatus(
              (err && err.message) || "Could not load forecast discussion.",
              "error"
            );
            var meta = $("discussion-meta");
            var secs = $("discussion-sections");
            var raw = $("discussion-raw");
            if (meta) meta.hidden = true;
            if (secs) secs.hidden = true;
            if (raw) raw.hidden = true;
          });

        return Promise.all([apiNws(gridUrl), apiNws(forecastUrl), pointsData]);
      })
      .then(function (results) {
        if (isOutdated()) return;
        if (!isBackground) tryCloseLocationDialog();

        var gridGeo = results[0];
        var forecastGeo = results[1];
        var pointsData = results[2];

        var timeline = BetterWeatherGrid.buildHourlyTimeline(gridGeo);

        var well = $("chart-well");
        var secChart = $("section-chart");
        /* Visible before building: the charts are measured as they are built */
        if (secChart) secChart.hidden = false;
        if (well) well.hidden = false;
        setChartLoadingUi(false);

        var chartsOk = buildGridCharts(pointsData, timeline);

        var sub = $("chart-subtitle");
        if (sub) {
          var u = timeline.updateTime || pointsData.properties.updateTime;
          sub.textContent = u
            ? "Forecast updated " + formatShortTime(u)
            : "From NWS forecastGridData";
        }

        renderPeriodCards($("period-strip"), forecastGeo);
        showRecords(lat, lon, gridGeo, forecastGeo);

        if (secChart) secChart.hidden = !chartsOk;
        if (secPeriods) secPeriods.hidden = false;

        setLocationUiCompact(true);

        saveLocation({
          lat: lat,
          lon: lon,
          zip: lastPlaceInputs.zip,
          city: lastPlaceInputs.city,
          state: lastPlaceInputs.state,
        });

        if (chartsOk) {
          if (isBackground) setStatus("status-banner", "");
          else hideStatus();
        } else {
          destroyGridCharts();
          if (well) well.hidden = true;
        }
      })
      .catch(function (err) {
        console.error(err);
        if (isOutdated()) return;
        if (isBackground) {
          setStatus("status-banner", err.message || "Could not update forecast.", "error");
          return;
        }
        tryCloseLocationDialog();
        destroyGridCharts();
        setChartLoadingUi(false);
        var well = $("chart-well");
        if (well) well.hidden = true;
        showSections(false);
        setDiscussionVisible(false);
        clearDiscussionUi();
        showStatus(err.message || "Something went wrong.", "error");
      })
      .finally(function () {
        if (isOutdated()) return;
        forecastLoadInFlight = false;
        if (!isBackground) setLoading(false);
        if (mainEl) mainEl.setAttribute("aria-busy", "false");
      });
  }

  function onTabVisible() {
    if (document.visibilityState !== "visible") return;
    if (!pageReadyForTabRefresh) return;
    if (activeLat == null || activeLon == null) return;
    if (forecastLoadInFlight) return;
    loadForecast(activeLat, activeLon, { background: true });
  }

  function onGeolocate() {
    if (!navigator.geolocation) {
      showStatus("Geolocation is not supported in this browser.", "error");
      return;
    }
    setLoading(true);
    showStatus("Getting location…", "loading");
    navigator.geolocation.getCurrentPosition(
      function (pos) {
        lastPlaceInputs = { zip: "", city: "", state: "" };
        syncPlaceInputs("", "", "");
        loadForecast(pos.coords.latitude, pos.coords.longitude);
      },
      function () {
        setLoading(false);
        showStatus(
          "Could not get location. Enter a ZIP or city and state, or check permissions.",
          "error"
        );
      },
      { enableHighAccuracy: false, timeout: 15000, maximumAge: 600000 }
    );
  }

  function onSubmitPlace(e) {
    e.preventDefault();
    var form = e.currentTarget;
    var place = readPlaceFromForm(form);
    var zip = place.zip;
    var city = place.city;
    var state = place.state;

    function reject(message, name) {
      showStatus(message, "error");
      markInvalidField(form.querySelector('[name="' + name + '"]'));
    }

    markInvalidField(null);

    if (zip) {
      if (!/^\d{5}(-\d{4})?$/.test(zip)) {
        reject("Enter a valid 5-digit U.S. ZIP code.", "zip");
        return;
      }
      if (city || state) {
        reject("Use either a ZIP code or city and state, not both.", "zip");
        return;
      }
      setLoading(true);
      showStatus("Looking up location…", "loading");
      apiGeocode({ zip: zip })
        .then(function (geo) {
          lastPlaceInputs = { zip: zip, city: "", state: "" };
          syncPlaceInputs(zip, "", "");
          loadForecast(geo.lat, geo.lon);
        })
        .catch(function (err) {
          setLoading(false);
          reject(err.message || "Could not find that location.", "zip");
        });
      return;
    }

    if (city || state) {
      if (!city || !state) {
        reject("Enter both city and state (e.g. Seattle and WA).", city ? "state" : "city");
        return;
      }
      if (!/^[A-Z]{2}$/.test(state)) {
        reject("State must be a two-letter code (e.g. WA).", "state");
        return;
      }
      setLoading(true);
      showStatus("Looking up location…", "loading");
      apiGeocode({ city: city, state: state })
        .then(function (geo) {
          lastPlaceInputs = { zip: "", city: city, state: state };
          syncPlaceInputs("", city, state);
          loadForecast(geo.lat, geo.lon);
        })
        .catch(function (err) {
          setLoading(false);
          reject(err.message || "Could not find that location.", "city");
        });
      return;
    }

    reject("Enter a ZIP code, or a city and state.", "zip");
  }

  function init() {
    var btn = $("btn-geolocate");
    var form = $("form-place");
    if (btn) btn.addEventListener("click", onGeolocate);
    if (form) form.addEventListener("submit", onSubmitPlace);

    var btnHero = $("btn-geolocate-hero");
    var formHero = $("form-place-hero");
    if (btnHero) btnHero.addEventListener("click", onGeolocate);
    if (formHero) formHero.addEventListener("submit", onSubmitPlace);

    var dlg = $("location-dialog");
    var changeBtn = $("btn-change-location");
    if (changeBtn && dlg && typeof dlg.showModal === "function") {
      changeBtn.addEventListener("click", function () {
        dlg.showModal();
        var zip = $("input-zip");
        if (zip) zip.focus();
      });
      $("btn-close-location").addEventListener("click", tryCloseLocationDialog);
      dlg.addEventListener("close", onLocationDialogClose);
      /* Outside the dialog's content is its backdrop. The press must start there too,
         so that dragging to select text in a field doesn't close it. */
      var pressedOutside = false;
      dlg.addEventListener("pointerdown", function (e) {
        pressedOutside = e.target === dlg;
      });
      dlg.addEventListener("click", function (e) {
        if (pressedOutside && e.target === dlg) tryCloseLocationDialog();
      });
    }

    document.addEventListener("visibilitychange", onTabVisible);
    BetterWeatherTheme.onChange(recolorGridCharts);
    initHourSelection();

    var saved = loadSavedLocation();
    if (saved) {
      lastPlaceInputs = {
        zip: saved.zip || "",
        city: saved.city || "",
        state: saved.state || "",
      };
      syncPlaceInputs(saved.zip || "", saved.city || "", saved.state || "");
      loadForecast(saved.lat, saved.lon).finally(function () {
        pageReadyForTabRefresh = true;
      });
    } else {
      pageReadyForTabRefresh = true;
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();

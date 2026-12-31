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
  let chartViews = [];
  /** The selected hour, an index into chartHours, shared by every chart and legend. */
  let selectedHour = 0;
  let chartHours = [];
  let chartTimeline = null;
  /** Whether the sun is up, for each of chartHours. */
  let chartDaylight = [];
  /** Name of the place on the page, for its title. */
  let placeName = "";
  let hourFormatter = null;
  let chartTimeZone = "UTC";
  /** Finds, loads, refreshes and saves the location; from js/currentLocation.js. */
  let currentLocation = null;
  /** Saves, reuses and requests the periods' records and averages; from js/records.js. */
  let periodRecords = null;
  /** The Radar section, which has its own requests; from js/radar.js. */
  let radar = null;
  /**
   * What the open location dialog is waiting for: "lookup", then the location that was
   * looked up, or null. The dialog closes when the weather service recognizes that
   * location, but not for any other.
   */
  let dialogAwaits = null;
  /** The message about the lookup that is on, or null. */
  let lookupMessage = null;
  /** The error if the last load failed altogether, or null. */
  let loadError = null;
  /**
   * The elevation of the location on the page, in feet or null if it isn't known: {promise,
   * resolve}. Comes with the chart data, and records need it.
   */
  let elevation = null;

  function $(id) {
    return document.getElementById(id);
  }

  /** Where the focus goes when the "Try again" that has it goes away. */
  const AFTER_RETRY = {
    "status-banner": "btn-change-location",
    "periods-note": "periods-heading",
    "chart-note": "chart-heading",
    "discussion-note": "discussion-heading",
  };

  /**
   * Show a message, or hide it if it is empty.
   * @param {string} id - of the box. The ids in it start the same, with -text and -retry.
   * @param {string} message
   * @param {string} [kind] - "loading" or "error"
   * @param {boolean} [canRetry] - with "Try again", which does nothing while loading
   */
  function setStatus(id, message, kind, canRetry) {
    const box = $(id);
    const text = $(id + "-text");
    const retry = $(id + "-retry");
    if (retry) {
      if (kind === "loading") retry.setAttribute("aria-disabled", "true");
      else retry.removeAttribute("aria-disabled");
      if (!canRetry && document.activeElement === retry) $(AFTER_RETRY[id]).focus();
      retry.hidden = !canRetry;
    }
    box.hidden = !message;
    box.className = "status-banner";
    if (kind) box.classList.add("status-banner--" + kind);
    text.setAttribute("role", kind === "error" ? "alert" : "status");
    text.textContent = message;
  }

  /**
   * Show a message about the location form: in the dialog if that is open. If not, an error
   * goes with that of a failed load, which can still be tried again.
   */
  function showStatus(message, kind) {
    if ($("location-dialog").open) {
      setStatus("dialog-status", message, kind);
    } else if (kind === "error" && loadError) {
      setStatus("status-banner", message.replace(/\.$/, "") + ". " + loadError, kind, true);
    } else {
      setStatus("status-banner", message, kind);
    }
  }

  /** Show the error of a failed load, or nothing if it didn't fail. */
  function showLoadError() {
    if (loadError) setStatus("status-banner", loadError, "error", true);
    else setStatus("status-banner", "");
  }

  function isLoadingStatus(id) {
    return !$(id).hidden && $(id + "-text").getAttribute("role") === "status";
  }

  /** Say that the page is loading. Keeps "Try again" if it has the focus. */
  function showLoading(message) {
    const isRetry = document.activeElement === $("status-banner-retry");
    setStatus("status-banner", message, "loading", isRetry);
  }

  /** Call back with each field of both location forms. */
  function forEachPlaceInput(callback) {
    ["zip", "city", "state"].forEach(function (name) {
      callback($("input-" + name));
      callback($("input-" + name + "-hero"));
    });
  }

  /** A lookup goes on after the dialog closes, but its errors are no longer of use. */
  function onLocationDialogClose() {
    /* This event comes late, so the dialog can already be open again */
    if ($("location-dialog").open) return;
    if (isLoadingStatus("dialog-status")) {
      setStatus("status-banner", $("dialog-status-text").textContent, "loading");
    }
    setStatus("dialog-status", "");
    dialogAwaits = null;
    markInvalidField(null);
  }

  /** Mark the field to correct, or none, and move there. */
  function markInvalidField(field) {
    forEachPlaceInput(function (input) {
      input.removeAttribute("aria-invalid");
    });
    if (!field) return;
    field.setAttribute("aria-invalid", "true");
    field.focus();
  }

  function tryCloseLocationDialog() {
    const dlg = $("location-dialog");
    if (!dlg || typeof dlg.close !== "function") return;
    try {
      if (dlg.open) dlg.close();
    } catch (e) {
      /* ignore */
    }
  }

  /** localStorage, or null if the browser blocks it. */
  function browserStorage() {
    try {
      return localStorage;
    } catch (e) {
      return null;
    }
  }

  /** Request from NWS through the site's proxy. Never uses or keeps a copy the browser saved. */
  function requestNws(request, url) {
    return request("api/nws.php?url=" + encodeURIComponent(url), { cache: "no-store" });
  }

  function readPlaceFromForm(form) {
    const zipEl = form.querySelector('[name="zip"]');
    const cityEl = form.querySelector('[name="city"]');
    const stateEl = form.querySelector('[name="state"]');
    return {
      zip: zipEl ? String(zipEl.value).trim() : "",
      city: cityEl ? String(cityEl.value).trim() : "",
      state: stateEl ? String(stateEl.value).trim().toUpperCase() : "",
    };
  }

  function syncPlaceInputs(zip, city, state) {
    const zipIds = ["input-zip", "input-zip-hero"];
    const cityIds = ["input-city", "input-city-hero"];
    const stateIds = ["input-state", "input-state-hero"];
    for (let zi = 0; zi < zipIds.length; zi++) {
      const z = $(zipIds[zi]);
      if (z) z.value = zip;
    }
    for (let ci = 0; ci < cityIds.length; ci++) {
      const c = $(cityIds[ci]);
      if (c) c.value = city;
    }
    for (let si = 0; si < stateIds.length; si++) {
      const s = $(stateIds[si]);
      if (s) s.value = state;
    }
  }

  function formatShortTime(iso) {
    try {
      const d = new Date(iso);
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

  /** The time, with the day unless that is today. */
  function formatUpdatedAt(ms) {
    const date = new Date(ms);
    if (date.toDateString() !== new Date(Date.now()).toDateString()) return formatShortTime(ms);
    return date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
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
    for (let i = 0; i < chartViews.length; i++) {
      if (chartViews[i].chart) chartViews[i].chart.destroy();
      chartViews[i].strips.forEach(function (strip) {
        strip.el.remove();
      });
      for (let j = 0; j < chartViews[i].series.length; j++) {
        chartViews[i].series[j].ring.remove();
      }
    }
    chartViews = [];
  }

  function hasNumericSeries(arr) {
    if (!arr || !arr.length) return false;
    for (let i = 0; i < arr.length; i++) {
      if (arr[i] != null && !isNaN(arr[i])) return true;
    }
    return false;
  }

  function setWrapVisible(id, vis) {
    const el = $(id);
    if (el) el.hidden = !vis;
  }

  const PX_PER_CHART_HOUR = 16;
  /** Space above each plot: a row for the dates, then room for labels on high values. */
  const DATE_ROOM = 18;
  const LABEL_ROOM = 18;
  /** The same for plots without number labels: just room for the selected hour's ring. */
  const RING_ROOM = 8;
  /** Extra space between the bars and the hours below them, for a strip of totals.
      Matches --strip-room in css/styles.css. */
  const STRIP_ROOM = 22;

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
    for (let i = 0; i < chartViews.length; i++) {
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
    const when = hourFormatter.format(new Date(chartHours[selectedHour]));
    const slider = $("hour-slider");
    slider.value = String(selectedHour);
    const weather = BetterWeatherLabels.describeHour(
      chartTimeline,
      selectedHour,
      chartDaylight[selectedHour]
    );
    slider.setAttribute("aria-valuetext", weather ? when + ": " + weather : when);
    $("hour-when").textContent = when;

    const x = (selectedHour + 0.5) * PX_PER_CHART_HOUR;
    for (let i = 0; i < chartViews.length; i++) {
      const view = chartViews[i];
      if (view.marker) view.marker.style.transform = "translateX(" + x + "px)";
      for (let j = 0; j < view.series.length; j++) {
        const entry = view.series[j];
        const v = entry.dataset.data[selectedHour];
        const details = entry.dataset.details;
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
    let selected = null;
    strip.blocks.forEach(function (block, i) {
      const isSelected = selectedHour >= block.from && selectedHour < block.to;
      if (isSelected) selected = block;
      if (strip.boxes[i]) strip.boxes[i].classList.toggle("block-strip__box--selected", isSelected);
    });
    strip.value.textContent = strip.legendText(selected);
  }

  function scrollToHour(x) {
    if (!chartViews.length) return;
    let width = Infinity;
    for (let i = 0; i < chartViews.length; i++) {
      width = Math.min(width, chartViews[i].scroller.clientWidth);
    }
    const scroller = chartViews[0].scroller;
    const margin = 24;
    if (x < scroller.scrollLeft + margin || x > scroller.scrollLeft + width - margin) {
      scroller.scrollLeft = x - width / 2;
      syncScroll(scroller);
    }
  }

  /** Scroll the other charts to match, noting where each was put for onChartScroll. */
  function syncScroll(source) {
    const left = source.scrollLeft;
    for (let i = 0; i < chartViews.length; i++) {
      const view = chartViews[i];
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
    const scroller = e.currentTarget;
    for (let i = 0; i < chartViews.length; i++) {
      const view = chartViews[i];
      if (view.scroller !== scroller) continue;
      if (view.syncedLeft === scroller.scrollLeft) return;
      view.syncedLeft = null;
    }
    syncScroll(scroller);
  }

  function initHourSelection() {
    let pointerX = null;
    let pointerY = null;

    function selectAt(e) {
      const left = e.currentTarget.getBoundingClientRect().left;
      const index = Math.floor((e.clientX - left) / PX_PER_CHART_HOUR);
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

    const plots = document.querySelectorAll(".chart-plot");
    for (let i = 0; i < plots.length; i++) {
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
    let m = 0;
    function consider(arr) {
      if (!arr || !arr.length) return;
      for (let i = 0; i < arr.length; i++) {
        const v = arr[i];
        if (v != null && !isNaN(v) && v > m) m = v;
      }
    }
    consider(speedArr);
    consider(gustArr);
    if (m <= 0) m = 15;
    const headroom = Math.max(10, Math.ceil(m * 0.22));
    const target = m + headroom;
    const rounded = Math.ceil(target / 5) * 5;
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
        const ctx = chart.ctx;
        ctx.save();
        ctx.font = '600 12px system-ui, "Outfit", sans-serif';
        ctx.textAlign = "center";
        ctx.lineWidth = 3;
        ctx.lineJoin = "round";
        ctx.strokeStyle = BetterWeatherTheme.color("--card");

        const columns = [];
        for (let i = 0; i < chart.data.labels.length; i += labelEveryH) {
          const column = [];
          for (let di = 0; di < chart.data.datasets.length; di++) {
            const ds = chart.data.datasets[di];
            const text = BetterWeatherLabels.formatLabel(ds.valueFormat, ds.data[i]);
            if (!text) continue;
            const point = chart.getDatasetMeta(di).data[i];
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

        const area = chart.chartArea;
        const placed = BetterWeatherLabels.placeLabels(columns, {
          left: area.left,
          right: area.right,
          top: area.top - LABEL_ROOM,
          bottom: area.bottom,
        });
        for (let p = 0; p < placed.length; p++) {
          const label = placed[p];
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
    const SVG = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(SVG, "svg");
    svg.setAttribute("class", "stacked-charts__legend-line");
    const line = document.createElementNS(SVG, "line");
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
    const sample = document.createElement("span");
    sample.className = "stacked-charts__legend-bar";
    sample.style.backgroundColor = "var(" + colorVar + ")";
    return sample;
  }

  /** Legend entry with a live value; returns the element that holds the value. */
  function addLegendEntry(ul, sample, label) {
    const li = document.createElement("li");
    li.className = "stacked-charts__legend-item";
    sample.setAttribute("aria-hidden", "true");
    const text = document.createElement("span");
    text.textContent = label + " ";
    const value = document.createElement("b");
    value.className = "stacked-charts__legend-value";
    text.appendChild(value);
    li.appendChild(sample);
    li.appendChild(text);
    ul.appendChild(li);
    return value;
  }

  function addSeriesLegend(ul, dataset) {
    const sample = isBar(dataset) ? barSample(dataset.colorVar) : lineSample(dataset);
    const value = addLegendEntry(ul, sample, dataset.label);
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
        const text = block && block.inches > 0 ? total(block) : "";
        if (row !== "liquid") return text && "· " + text;
        return text || (block ? "None" : "–");
      },
    };
  }

  /** What a hazard's strip says. */
  function hazardText(type, hourStarts) {
    const name = BetterWeatherLabels.formatHazard(type);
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
        const endMs = hourStarts[block.to - 1] + 3600000;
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
    const ul = document.createElement("ul");
    ul.className = "block-strip";
    ul.setAttribute("aria-label", text.name);
    plot.appendChild(ul);
    const boxes = blocks.map(function (block) {
      if (!text.hasBox(block)) return null;
      const box = document.createElement("li");
      box.className = "block-strip__box";
      /* Less a pixel at each side, for a gap between neighbors */
      box.style.left = block.from * PX_PER_CHART_HOUR + 1 + "px";
      box.style.width = (block.to - block.from) * PX_PER_CHART_HOUR - 2 + "px";
      const label = document.createElement("span");
      label.className = "block-strip__label";
      label.setAttribute("aria-hidden", "true");
      box.appendChild(label);
      ul.appendChild(box);
      label.textContent = text.box(block, function (candidate) {
        label.textContent = candidate;
        return label.offsetWidth <= box.clientWidth;
      });
      const spoken = document.createElement("span");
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
    for (let i = 0; i < scale.ticks.length; i++) {
      const tick = document.createElement("span");
      tick.textContent = scale.ticks[i].label;
      tick.style.top = scale.getPixelForTick(i) + "px";
      el.appendChild(tick);
    }
  }

  const LINE_PATTERNS = {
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
  const PRECIPITATION_ROWS = {
    rain: { label: "Rain", colorName: "rain-coverage" },
    snow: { label: "Snow", colorName: "snow" },
    freezingRain: { label: "Freezing rain", colorName: "freezing-rain" },
    sleet: { label: "Sleet", colorName: "sleet" },
  };

  /**
   * What there is to show of the timeline: {showA, showB, showC, thunder, hasThunder, types,
   * totals, hazards}. Throws if there is nothing.
   */
  function findPlots(timeline) {
    if (!timeline.hourStarts.length) {
      throw new Error("No hourly grid data returned for this location.");
    }
    const wx = timeline.weather || [];
    const thunder = BetterWeatherGrid.thunderLine(timeline);
    const hasThunder = hasNumericSeries(thunder);
    const plots = {
      showA:
        hasNumericSeries(timeline.temperatureF) ||
        hasNumericSeries(timeline.dewpointF) ||
        hasNumericSeries(timeline.windChillF),
      showB: hasNumericSeries(timeline.windMph) || hasNumericSeries(timeline.gustMph),
      showC:
        hasNumericSeries(timeline.relativeHumidity) ||
        hasNumericSeries(timeline.pop) ||
        hasNumericSeries(timeline.skyCover) ||
        hasThunder,
      thunder: thunder,
      hasThunder: hasThunder,
      types: BetterWeatherGrid.precipitationTypes(wx),
      totals: BetterWeatherGrid.precipitationTotals(timeline),
      hazards: BetterWeatherGrid.hazardRows(wx),
    };
    const hasAny =
      plots.showA ||
      plots.showB ||
      plots.showC ||
      plots.types.length ||
      plots.totals.liquid ||
      plots.hazards.length;
    if (!hasAny) throw new Error("Grid forecast has no plottable data.");
    return plots;
  }

  /** @param {object} plots - from findPlots */
  function buildGridCharts(pointsData, timeline, plots) {
    /* A background refresh keeps the selected time, whose index may have moved */
    const isRefresh = chartHours.length > 0;
    const keepMs = isRefresh && selectedHour > 0 ? chartHours[selectedHour] : null;
    destroyGridCharts();
    chartHours = [];

    const tz = (pointsData.properties && pointsData.properties.timeZone) || "UTC";
    const coords = pointsData.geometry && pointsData.geometry.coordinates;
    const lon = coords ? coords[0] : 0;
    const lat = coords ? coords[1] : 0;
    const hourStarts = timeline.hourStarts;
    chartTimeZone = tz;
    hourFormatter = makeHourFormatter(tz);

    const n = hourStarts.length;
    const stackedEl = $("stacked-charts");
    stackedEl.style.setProperty("--chart-plot-width", n * PX_PER_CHART_HOUR + "px");

    const labelEveryH = n > 144 ? 6 : 3;
    const hourLabels = hourStarts.map(function (ms, i) {
      return i % labelEveryH === 0 ? BetterWeatherLabels.formatHour(ms, tz) : "";
    });
    const nights = BetterWeatherChartPlugins.nightBands(hourStarts, lat, lon);
    const dateStrip = BetterWeatherChartPlugins.createDateStripPlugin(hourStarts, tz);
    const totals = plots.totals;
    const pointValueLabels = makePointValueLabelsPlugin(labelEveryH);

    function pointRadius(ctx) {
      return ctx.dataIndex % labelEveryH === 0 ? 3 : 0;
    }

    function drawNights(el, area) {
      el.innerHTML = "";
      el.style.top = area.top + "px";
      el.style.height = area.height + "px";
      for (let i = 0; i < nights.length; i++) {
        const band = document.createElement("span");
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
      const panel = $("wrap-panel-" + key);
      const isPrecipitation = key in PRECIPITATION_ROWS;
      const topRoom = isPrecipitation ? RING_ROOM : LABEL_ROOM;
      const blocks = totals[key];
      /* Makes the row taller by STRIP_ROOM, so set it before the chart is measured */
      if (isPrecipitation) panel.classList.toggle("precipitation-row--totals", !!blocks);
      const chart = new Chart($("chart-panel-" + key), {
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

      const plot = panel.querySelector(".chart-plot");
      const marker = panel.querySelector(".chart-marker");
      marker.style.top = chart.chartArea.top + "px";
      marker.style.height = chart.chartArea.height + "px";
      drawNights(panel.querySelector(".chart-night"), chart.chartArea);
      fillAxis(panel.querySelector(".chart-axis"), chart.scales.y);

      const legend = $("legend-panel-" + key);
      legend.innerHTML = "";
      const view = {
        chart: chart,
        scroller: plot.parentNode,
        marker: marker,
        syncedLeft: null,
        strips: [],
        series: datasets.map(function (dataset) {
          const ring = document.createElement("div");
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
        const total = document.createElement("b");
        total.className = "stacked-charts__legend-value stacked-charts__legend-value--total";
        view.series[0].value.after(" ", total);
        const strip = addBlockStrip(plot, blocks, total, totalsText(key));
        strip.el.style.top = chart.chartArea.bottom + 5 + "px";
        view.strips.push(strip);
      }
      chartViews.push(view);
    }

    /** The liquid total's own row, which has no chart. */
    function addLiquidRow(blocks) {
      const legend = $("legend-panel-liquid");
      legend.innerHTML = "";
      const value = addLegendEntry(
        legend,
        barSample("--text-muted"),
        "Liquid total, with snow and ice melted"
      );
      value.classList.add("stacked-charts__legend-value--total");
      const plot = $("wrap-panel-liquid").querySelector(".chart-plot");
      chartViews.push({
        scroller: plot.parentNode,
        syncedLeft: null,
        series: [],
        strips: [addBlockStrip(plot, blocks, value, totalsText("liquid"))],
      });
    }

    /** One line per hazard, all in one scroller, with the hours below them. */
    function addHazards(rows) {
      const lines = $("hazard-lines");
      lines.innerHTML = "";
      const strips = rows.map(function (row) {
        const line = document.createElement("div");
        line.className = "hazard-line";
        const name = document.createElement("p");
        name.className = "hazard-line__name";
        name.textContent = BetterWeatherLabels.formatHazard(row.type) + " ";
        const value = document.createElement("b");
        value.className = "stacked-charts__legend-value";
        name.appendChild(value);
        line.appendChild(name);
        lines.appendChild(line);
        return addBlockStrip(line, row.blocks, value, hazardText(row.type, hourStarts));
      });

      const hours = $("hazard-hours");
      hours.innerHTML = "";
      hourLabels.forEach(function (text, i) {
        if (!text) return;
        const label = document.createElement("span");
        label.textContent = text;
        label.style.left = (i + 0.5) * PX_PER_CHART_HOUR + "px";
        /* As on the charts: centered, except that the ends stay inside the timeline */
        const shift = i === 0 ? 0 : i === n - 1 ? -100 : -50;
        label.style.transform = "translateX(" + shift + "%)";
        hours.appendChild(label);
      });

      const plot = lines.parentNode;
      chartViews.push({
        scroller: plot.parentNode,
        marker: plot.querySelector(".chart-marker"),
        syncedLeft: null,
        series: [],
        strips: strips,
      });
    }

    const wx = timeline.weather || [];
    function wxSeries(kind) {
      return wx.map(function (w) {
        return w[kind];
      });
    }
    const showA = plots.showA;
    const showB = plots.showB;
    const showC = plots.showC;
    const thunder = plots.thunder;
    const hasThunder = plots.hasThunder;
    const types = plots.types;
    const hazards = plots.hazards;

    setWrapVisible("wrap-panel-a", showA);
    setWrapVisible("wrap-panel-b", showB);
    setWrapVisible("wrap-panel-c", showC);
    setWrapVisible("label-thunder", hasThunder);
    $("chart-panel-c").setAttribute(
      "aria-label",
      "Humidity, precipitation chance" + (hasThunder ? ", sky and thunder" : " and sky") + " chart"
    );
    const hasPrecipitationRows = types.length > 0 || !!totals.liquid;
    /* Hail is listed with the hazards, but a forecast with hail isn't dry */
    const hasHail = hazards.some(function (row) {
      return row.type === "hail";
    });
    const isDry = timeline.hasWeather && !hasPrecipitationRows && !hasHail;
    setWrapVisible("wrap-precipitation", hasPrecipitationRows || isDry);
    setWrapVisible("precipitation-none", isDry);
    setWrapVisible("wrap-panel-liquid", !!totals.liquid);
    Object.keys(PRECIPITATION_ROWS).forEach(function (type) {
      setWrapVisible("wrap-panel-" + type, types.indexOf(type) >= 0);
    });

    setWrapVisible("wrap-hazards", hazards.length > 0);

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
      const windYMax = windAxisMaxMph(timeline.windMph, timeline.gustMph);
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
      const percentages = [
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
      const row = PRECIPITATION_ROWS[type];
      const details = wx.map(function (w) {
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
    chartTimeline = timeline;
    chartDaylight = hourStarts.map(function (ms) {
      return BetterWeatherChartPlugins.isSunUp(ms + 1800000, lat, lon);
    });
    $("hour-slider").max = String(n - 1);
    const kept = keepMs == null ? 0 : hourStarts.indexOf(keepMs);
    syncScroll(chartViews[0].scroller);
    /* Leave the scroll position alone unless this is a new place or the hour is gone */
    selectHour(kept, !isRefresh || kept < 0);
  }

  const WX_SVG =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">';
  const WEATHER_ICON_HTML = {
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

  function setLocationUiCompact(isCompact) {
    const hero = $("section-location-hero");
    const hadFocus = hero.contains(document.activeElement);
    $("location-summary").hidden = !isCompact;
    $("btn-change-location").hidden = !isCompact;
    /* The button replaces the form. Hiding the form would lose the focus. */
    if (isCompact && hadFocus) $("btn-change-location").focus();
    hero.hidden = isCompact;
  }

  /** Returns each card's bottom line, for showRecords to fill in. */
  function renderPeriodCards(container, forecastGeo) {
    container.innerHTML = "";
    return forecastGeo.properties.periods.map(function (period) {
      const content = BetterWeatherPeriodCard.describe(period);
      const card = document.createElement("article");
      card.className = "period-card";
      if (content.isNight) card.classList.add("period-card--night");
      card.setAttribute("role", "listitem");

      const head = document.createElement("div");
      head.className = "period-card__head";

      const iconWrap = document.createElement("span");
      iconWrap.className = "period-card__icon-wrap";
      iconWrap.setAttribute("aria-hidden", "true");
      iconWrap.innerHTML = WEATHER_ICON_HTML[content.icon];
      head.appendChild(iconWrap);

      const headText = document.createElement("div");
      headText.className = "period-card__head-text";

      const name = document.createElement("p");
      name.className = "period-card__name";
      name.textContent = content.name;
      if (content.date) {
        const date = document.createElement("time");
        date.className = "period-card__date";
        date.dateTime = content.date.iso;
        date.textContent = content.date.text;
        name.append(" ", date);
      }

      const tempRow = document.createElement("div");
      tempRow.className = "period-card__temp-row";
      const temp = document.createElement("p");
      temp.className = "period-card__temp";
      temp.textContent = content.temperature;
      tempRow.appendChild(temp);

      headText.appendChild(name);
      headText.appendChild(tempRow);
      head.appendChild(headText);
      card.appendChild(head);

      const short = document.createElement("p");
      short.className = "period-card__short";
      short.textContent = content.forecast;

      /* Empty for now, but there from the start so the cards don't grow */
      const comparison = document.createElement("p");
      comparison.className = "period-card__comparison";

      card.appendChild(short);
      card.appendChild(comparison);
      container.appendChild(card);
      return comparison;
    });
  }

  /**
   * Add the line about the record or average to the period cards. The forecast is fine
   * without it.
   * @param {HTMLElement[]} lines - from renderPeriodCards
   */
  function showRecords(load, forecastGeo, lines) {
    const periods = forecastGeo.properties.periods;
    /* Until the elevation is known, or won't be */
    $("section-periods").classList.add("records-loading");
    elevation.promise.then(function (feet) {
      followRecords(load, feet, periods, lines);
    });
  }

  function followRecords(load, feet, periods, lines) {
    const location = { lat: load.location.lat, lon: load.location.lon, feet: feet };
    periodRecords.follow(load.getMore, location, periods, function (update) {
      const records = update.records;
      function setText(el, text) {
        if (el.textContent === text) return;
        el.textContent = text;
        el.classList.toggle("records-fade-in", update.isFresh);
      }
      $("section-periods").classList.toggle("records-loading", update.isLoading);
      let hasAverages = false;
      periods.forEach(function (period, i) {
        const facts = records && BetterWeatherRecords.find(period, records);
        if (facts && facts.average !== null) hasAverages = true;
        const content = BetterWeatherPeriodCard.describe(period, facts);
        setText(lines[i], content.comparison);
        lines[i].classList.toggle("period-card__comparison--near-record", content.isNearRecord);
      });
      const station = records && BetterWeatherRecords.stationFacts(records);
      setText(
        $("records-source"),
        station ? BetterWeatherPeriodCard.describeSource(station, hasAverages) : ""
      );
    });
  }

  /**
   * Title such as "Ann Arbor, MI, 43° Sunny — Better Weather", with the forecast for the
   * hour it is now. Without the weather if that isn't loaded.
   */
  function updateTitle() {
    const index = Math.floor((Date.now() - chartHours[0]) / 3600000);
    const weather =
      index >= 0 && index < chartHours.length
        ? BetterWeatherLabels.briefWeather(chartTimeline, index, chartDaylight[index])
        : "";
    const start = [placeName, weather].filter(Boolean).join(", ");
    const title = start ? start + " — Better Weather" : "Better Weather — NWS forecast";
    if (document.title !== title) document.title = title;
  }

  function updateLocationReadout(pointsData) {
    const props = pointsData.properties || {};
    const rel = props.relativeLocation;
    let city = "";
    let state = "";
    if (rel && rel.properties) {
      city = rel.properties.city || "";
      state = rel.properties.state || "";
    }
    placeName = [city, state].filter(Boolean).join(", ");
    updateTitle();
    const line = placeName || "Forecast loaded";
    const el = $("location-summary");
    if (el) el.textContent = line;
    const heroRead = $("location-readout-hero");
    if (heroRead) heroRead.textContent = line;
  }

  /** Wait for the elevation of a new location. */
  function resetElevation() {
    elevation = {};
    elevation.promise = new Promise(function (resolve) {
      elevation.resolve = resolve;
    });
  }

  function readElevation(gridGeo) {
    const value = ((gridGeo.properties || {}).elevation || {}).value;
    const feet = typeof value === "number" ? value * 3.28084 : null;
    elevation.resolve(feet);
    /* In case the chart data failed before, and so null was used until now */
    elevation.promise = Promise.resolve(feet);
  }

  /** The discussion on the page: its text, and {title, details, summary} for each section. */
  let shownDiscussion = { text: null, sections: [] };

  function clearDiscussionUi() {
    shownDiscussion = { text: null, sections: [] };
    $("discussion-meta").hidden = true;
    $("discussion-sections").hidden = true;
    $("discussion-sections").innerHTML = "";
    $("discussion-raw").hidden = true;
    $("discussion-raw").textContent = "";
  }

  function wfoFromPoints(pointsData) {
    const props = (pointsData && pointsData.properties) || {};
    const cwa = props.cwa;
    if (cwa && typeof cwa === "string") return cwa.toUpperCase();
    const fo = props.forecastOffice;
    if (fo && typeof fo === "string") {
      const m = fo.match(/\/offices\/([A-Z0-9]{3,4})\/?$/i);
      if (m && m[1]) return String(m[1]).toUpperCase();
    }
    return "";
  }

  /** NWS /products/{id} returns flat JSON-LD; grid GeoJSON uses properties. */
  function afdProductFields(afdProduct) {
    if (!afdProduct) return {};
    const nested = afdProduct.properties;
    if (nested && typeof nested === "object" && (nested.productText || nested.issuanceTime)) {
      return nested;
    }
    return afdProduct;
  }

  /** Discussion text comes from outside, so it is only ever added as text. */
  function renderDiscussionText(container, text) {
    container.textContent = "";
    let list = null;
    BetterWeatherDiscussion.parse(text).forEach(function (block) {
      if (block.type === "bullet") {
        if (!list) {
          list = document.createElement("ul");
          list.className = "discussion-list";
          container.appendChild(list);
        }
        const item = document.createElement("li");
        item.style.setProperty("--level", block.level);
        const marker = document.createElement("span");
        marker.className = "discussion-list__marker";
        marker.textContent = block.marker + " ";
        const itemText = document.createElement("span");
        itemText.textContent = block.text;
        item.appendChild(marker);
        item.appendChild(itemText);
        list.appendChild(item);
        return;
      }
      list = null;
      const isTable = block.type === "preformatted";
      const el = document.createElement(isTable ? "pre" : "p");
      el.textContent = block.text;
      /* Lets the keyboard scroll a wide table */
      if (isTable) el.tabIndex = 0;
      container.appendChild(el);
    });
  }

  function renderAfd(pointsData, afdProduct) {
    const sec = $("section-discussion");
    if (!sec) return;

    const meta = $("discussion-meta");
    const sectionsEl = $("discussion-sections");
    const rawEl = $("discussion-raw");

    const fields = afdProductFields(afdProduct);
    const issued = fields.issuanceTime || fields.issueTime || "";
    const text = fields.productText || "";
    /* Leaves alone what the visitor opened, and where they are in it */
    if (text === shownDiscussion.text) return;
    const previous = shownDiscussion.sections;
    shownDiscussion = { text: text, sections: [] };
    const focused = document.activeElement;

    const wfo = wfoFromPoints(pointsData) || fields.office || fields.issuingOffice || "";
    const metaParts = [wfo, issued && "Issued " + formatShortTime(issued)].filter(Boolean);
    if (meta) {
      meta.textContent = metaParts.join(" · ");
      meta.hidden = !metaParts.length;
    }

    const sections = BetterWeatherDiscussion.parseSections(text);
    if (sectionsEl) sectionsEl.innerHTML = "";

    if (sections && sections.length && sectionsEl) {
      for (let i = 0; i < sections.length; i++) {
        const s = sections[i];
        const details = document.createElement("details");
        details.className = "discussion-section";
        const before = previous.find(function (section) {
          return section.title === s.title;
        });
        details.open = before ? before.details.open : i < 2;

        const summary = document.createElement("summary");

        const t = document.createElement("span");
        t.className = "discussion-section__title";
        t.textContent = s.title;

        const hint = document.createElement("span");
        hint.className = "discussion-section__hint";
        hint.textContent = details.open ? "Hide" : "Show";

        summary.appendChild(t);
        summary.appendChild(hint);

        details.addEventListener("toggle", function (e) {
          const d = e.currentTarget;
          if (!d) return;
          const sm = d.querySelector("summary .discussion-section__hint");
          if (sm) sm.textContent = d.open ? "Hide" : "Show";
        });

        const body = document.createElement("div");
        body.className = "discussion-section__body discussion-text";
        renderDiscussionText(body, s.body);

        details.appendChild(summary);
        details.appendChild(body);
        sectionsEl.appendChild(details);
        shownDiscussion.sections.push({ title: s.title, details: details, summary: summary });
        if (before && before.summary === focused) summary.focus({ preventScroll: true });
      }

      sectionsEl.hidden = false;
      if (rawEl) rawEl.hidden = true;
      return;
    }

    // Fallback: raw text
    if (rawEl) {
      renderDiscussionText(rawEl, text);
      rawEl.hidden = false;
    }
    if (sectionsEl) sectionsEl.hidden = true;
  }

  function getDiscussion(request, pointsData) {
    const wfo = wfoFromPoints(pointsData);
    if (!wfo) return Promise.reject(new Error("No forecast office found for this location"));

    const listUrl =
      "https://api.weather.gov/products/types/AFD/locations/" +
      encodeURIComponent(wfo);

    return requestNws(request, listUrl).then(function (listData) {
      const graph = (listData && listData["@graph"]) || (listData && listData.graph) || [];
      if (!graph || !graph.length) throw new Error("No AFD products found for this office");

      let best = null;
      for (let i = 0; i < graph.length; i++) {
        const it = graph[i] || {};
        const t = it.issuanceTime || it.issueTime || "";
        const d = t ? new Date(t) : null;
        const ms = d && !isNaN(d.getTime()) ? d.getTime() : 0;
        if (!best || ms > best.ms) {
          const idAny = it.id || it["@id"] || "";
          best = { ms: ms, idAny: idAny, issuanceTime: t };
        }
      }
      if (!best || !best.idAny) throw new Error("Could not determine latest AFD product id");

      const idStr = String(best.idAny);
      const m = idStr.match(/\/products\/([^/?#]+)(?:[?#].*)?$/);
      const productId = m && m[1] ? m[1] : idStr;
      const productUrl = "https://api.weather.gov/products/" + encodeURIComponent(productId);
      return requestNws(request, productUrl);
    });
  }

  /** Show a section's content, or its placeholder, or neither. */
  function showOnly(name, part) {
    $(name + "-skeleton").hidden = part !== "skeleton";
    $(name + "-content").hidden = part !== "content";
  }

  /**
   * A section for the location module, which shows how its loading goes.
   * @param {string} name - starts the ids of its parts in index.html
   * @param {string} title - as in "Couldn't load [title]."
   * @param {object} parts
   * @param {function(request, load): Promise} parts.get
   * @param {function(data, load)} parts.show - calls showOnly once it has something to show.
   *   If the data can't be used, throws before changing the page.
   * @param {function} parts.clear - removes what is there for the last location
   * @param {function} [parts.fail]
   */
  function pageSection(name, title, parts) {
    const noteId = name + "-note";
    const root = "section-" + name;

    return {
      name: name,
      get: parts.get,
      clear: function () {
        parts.clear();
        setStatus(noteId, "");
        showOnly(name, null);
      },
      start: function (load) {
        $(root).hidden = false;
        $(root).setAttribute("aria-busy", "true");
        /* The message changes in place, so that "Try again" keeps the focus */
        if (!$(noteId).hidden) setStatus(noteId, "Trying again…", "loading", true);
        else if (load.updatedAt === null) showOnly(name, "skeleton");
      },
      show: function (data, load) {
        parts.show(data, load);
        $(root).setAttribute("aria-busy", "false");
        setStatus(noteId, "");
        /* No longer true, now that a section has loaded */
        if (loadError && !isLoadingStatus("status-banner")) setStatus("status-banner", "");
        loadError = null;
      },
      fail: function (err, load) {
        console.warn(err);
        if (parts.fail) parts.fail();
        $(root).setAttribute("aria-busy", "false");
        const hasContent = load.updatedAt !== null;
        if (!hasContent) showOnly(name, null);
        const message = hasContent
          ? "Couldn't update. Last updated " + formatUpdatedAt(load.updatedAt) + "."
          : "Couldn't load " + title + ".";
        setStatus(noteId, message, "error", true);
      },
    };
  }

  const PERIODS_SECTION = pageSection("periods", "At a glance", {
    get: function (request, load) {
      return requestForecast(request, load.points.properties.forecast);
    },
    show: function (forecastGeo, load) {
      const props = forecastGeo.properties || {};
      if (!(props.periods || []).length) throw new Error("No periods in the forecast");
      const lines = renderPeriodCards($("period-strip"), forecastGeo);
      showOnly("periods", "content");
      showRecords(load, forecastGeo, lines);
    },
    clear: function () {
      $("period-strip").innerHTML = "";
      $("records-source").textContent = "";
      $("section-periods").classList.remove("records-loading");
    },
  });

  const CHART_SECTION = pageSection("chart", "the hourly charts", {
    get: function (request, load) {
      return requestForecast(request, load.points.properties.forecastGridData);
    },
    show: function (gridGeo, load) {
      if (typeof Chart === "undefined") throw new Error("Chart scripts failed to load.");
      const timeline = BetterWeatherGrid.buildHourlyTimeline(gridGeo);
      const plots = findPlots(timeline);
      readElevation(gridGeo);
      /* Visible before building: the charts are measured as they are built */
      showOnly("chart", "content");
      buildGridCharts(load.points, timeline, plots);
      updateTitle();
      const updated = timeline.updateTime || load.points.properties.updateTime;
      $("chart-subtitle").textContent = updated
        ? "Forecast updated " + formatShortTime(updated)
        : "From NWS forecastGridData";
    },
    fail: function () {
      /* Records do without. Does nothing if the elevation is already known. */
      elevation.resolve(null);
    },
    clear: function () {
      destroyGridCharts();
      chartHours = [];
      $("chart-subtitle").textContent = "";
    },
  });

  const DISCUSSION_SECTION = pageSection("discussion", "the forecast discussion", {
    get: function (request, load) {
      return getDiscussion(request, load.points);
    },
    show: function (afdProduct, load) {
      if (!afdProductFields(afdProduct).productText) throw new Error("No discussion text");
      renderAfd(load.points, afdProduct);
      showOnly("discussion", "content");
    },
    clear: clearDiscussionUi,
  });

  /* Not Radar, which loads later than the rest, and stays if all of these fail */
  const SECTIONS = [PERIODS_SECTION, CHART_SECTION, DISCUSSION_SECTION];

  /** Request one of the forecasts that NWS lists for a location. */
  function requestForecast(request, url) {
    if (!url) return Promise.reject(new Error("Missing forecast URL in NWS response"));
    return requestNws(request, url);
  }

  function isFocusInSections() {
    return SECTIONS.some(function (section) {
      return $("section-" + section.name).contains(document.activeElement);
    });
  }

  function isFocusInRadar() {
    return $("section-radar").contains(document.activeElement);
  }

  function onLoadStart(load) {
    loadError = null;
    if (load.isRefresh) {
      showLoading("Updating forecast…");
      return;
    }
    /* Another try leaves alone what the visitor is typing, or looking up */
    if (!load.isRepeat) {
      syncPlaceInputs(load.location.zip, load.location.city, load.location.state);
      dialogAwaits = dialogAwaits === "lookup" ? load.location : null;
      lookupMessage = null;
    }
    if (dialogAwaits === load.location) setStatus("dialog-status", "Loading forecast…", "loading");
    showLoading("Loading forecast…");
    /* The last place's forecast is about to be hidden */
    if (isFocusInSections() || (!load.isRepeat && isFocusInRadar())) {
      $("btn-change-location").focus();
    }
    /* Another try is for the same location, which the radar can already show */
    if (!load.isRepeat) radar.clear();
    SECTIONS.forEach(function (section) {
      section.clear();
    });
    resetElevation();
    placeName = "";
    $("location-summary").textContent = "";
    $("location-readout-hero").textContent = "";
    updateTitle();
  }

  function onLocationFound(load) {
    const props = load.points.properties || {};
    if (!props.forecastGridData && !props.forecast) {
      throw new Error("The weather service has no forecast for this location.");
    }
    updateLocationReadout(load.points);
    setLocationUiCompact(true);
    radar.show({
      lat: load.location.lat,
      lon: load.location.lon,
      timeZone: props.timeZone,
    });
    if (load.isRefresh) return;
    if (isLoadingStatus("status-banner")) setStatus("status-banner", "");
    if (dialogAwaits === load.location) {
      setStatus("dialog-status", "");
      tryCloseLocationDialog();
    }
  }

  /** @param {Error|null} err - null if the location was found, but every section failed */
  function onLoadFail(err, load) {
    if (err) console.error(err);
    if (load.isRefresh) {
      loadError = "Couldn't update the forecast.";
      showLoadError();
      return;
    }
    loadError = err ? err.message || "Something went wrong." : "Couldn't load the forecast.";
    showLoadError();
    if (dialogAwaits === load.location) setStatus("dialog-status", loadError, "error");
    if (isFocusInSections()) $("status-banner-retry").focus();
    SECTIONS.forEach(function (section) {
      $("section-" + section.name).hidden = true;
    });
  }

  function onLoadFinish(load) {
    if (load.isRefresh && isLoadingStatus("status-banner")) setStatus("status-banner", "");
  }

  function onTabVisible() {
    if (document.visibilityState === "visible") currentLocation.refreshIfNeeded();
  }

  function awaitLookup(message) {
    lookupMessage = message;
    if ($("location-dialog").open) dialogAwaits = "lookup";
    showStatus(message, "loading");
  }

  function onGeolocate() {
    if (!navigator.geolocation) {
      showStatus("Geolocation is not supported in this browser.", "error");
      return;
    }
    markInvalidField(null);
    awaitLookup("Getting location…");
    currentLocation.chooseCurrentPosition(function () {
      lookupMessage = null;
      dialogAwaits = null;
      showStatus(
        "Could not get location. Enter a ZIP or city and state, or check permissions.",
        "error"
      );
    });
  }

  function onSubmitPlace(e) {
    e.preventDefault();
    const form = e.currentTarget;
    const place = readPlaceFromForm(form);
    const zip = place.zip;
    const city = place.city;
    const state = place.state;

    function reject(message, name) {
      /* The dialog stays open to correct this, even if an earlier choice is found */
      dialogAwaits = null;
      showStatus(message, "error");
      markInvalidField(form.querySelector('[name="' + name + '"]'));
    }

    function lookUp(params, name) {
      awaitLookup("Looking up location…");
      currentLocation.choose(params, function (err) {
        lookupMessage = null;
        reject(err.message || "Could not find that location.", name);
      });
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
      lookUp({ zip: zip }, "zip");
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
      lookUp({ city: city, state: state }, "city");
      return;
    }

    reject("Enter a ZIP code, or a city and state.", "zip");
  }

  function init() {
    const btn = $("btn-geolocate");
    const form = $("form-place");
    if (btn) btn.addEventListener("click", onGeolocate);
    if (form) form.addEventListener("submit", onSubmitPlace);

    const btnHero = $("btn-geolocate-hero");
    const formHero = $("form-place-hero");
    if (btnHero) btnHero.addEventListener("click", onGeolocate);
    if (formHero) formHero.addEventListener("submit", onSubmitPlace);

    const dlg = $("location-dialog");
    const changeBtn = $("btn-change-location");
    if (changeBtn && dlg && typeof dlg.showModal === "function") {
      changeBtn.addEventListener("click", function () {
        dlg.showModal();
        dialogAwaits = null;
        setStatus("dialog-status", "");
        if (lookupMessage) {
          /* From before the dialog was closed. It follows the visitor back in. */
          awaitLookup(lookupMessage);
          if (isLoadingStatus("status-banner")) showLoadError();
        }
        const zip = $("input-zip");
        if (zip) zip.focus();
      });
      $("btn-close-location").addEventListener("click", tryCloseLocationDialog);
      dlg.addEventListener("close", onLocationDialogClose);
      /* Outside the dialog's content is its backdrop. The press must start there too,
         so that dragging to select text in a field doesn't close it. */
      let pressedOutside = false;
      dlg.addEventListener("pointerdown", function (e) {
        pressedOutside = e.target === dlg;
      });
      dlg.addEventListener("click", function (e) {
        if (pressedOutside && e.target === dlg) tryCloseLocationDialog();
      });
    }

    document.addEventListener("visibilitychange", onTabVisible);
    /* The next hour's weather is already loaded, so a tab left open stays right */
    setInterval(updateTitle, 60000);
    BetterWeatherTheme.onChange(recolorGridCharts);
    initHourSelection();

    radar = BetterWeatherRadar.create({
      $: $,
      fetch: function (url, options) {
        return fetch(url, options);
      },
      now: function () {
        return Date.now();
      },
      loadMap: BetterWeatherRadarMap.load,
      isDark: BetterWeatherTheme.isDark,
      onThemeChange: BetterWeatherTheme.onChange,
      IntersectionObserver: window.IntersectionObserver,
    });
    periodRecords = BetterWeatherRecords.create({ storage: browserStorage() });
    currentLocation = BetterWeatherLocation.create({
      fetch: function (url, options) {
        return fetch(url, options);
      },
      geolocation: navigator.geolocation,
      storage: browserStorage(),
      now: function () {
        return Date.now();
      },
      sections: SECTIONS,
      onStart: onLoadStart,
      onFound: onLocationFound,
      onFail: onLoadFail,
      onFinish: onLoadFinish,
    });
    $("status-banner-retry").addEventListener("click", currentLocation.retry);
    SECTIONS.forEach(function (section) {
      $(section.name + "-note-retry").addEventListener("click", function () {
        currentLocation.retrySection(section);
      });
    });
    currentLocation.openSaved();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();

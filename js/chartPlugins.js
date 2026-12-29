/**
 * Day/night bands (exact transitions), and Chart.js plugins for dates and wind barbs.
 * Uses global SunCalc.getPosition for solar altitude (no extra chart deps) and
 * BetterWeatherTheme for colors, read on every draw so a redraw picks up the theme.
 */
(function (global) {
  "use strict";

  const REFRACT_RAD = (-0.833 * Math.PI) / 180;

  function isSunUp(ms, lat, lon) {
    if (typeof SunCalc === "undefined") return true;
    try {
      const p = SunCalc.getPosition(new Date(ms), lat, lon);
      return p.altitude > REFRACT_RAD;
    } catch (e) {
      return true;
    }
  }

  function findNextFlip(lo, hi, lat, lon) {
    const dLo = isSunUp(lo + 500, lat, lon);
    const dHi = isSunUp(hi - 500, lat, lon);
    if (dLo === dHi) return null;
    while (hi - lo > 90000) {
      const mid = (lo + hi) / 2;
      if (isSunUp(mid, lat, lon) === dLo) lo = mid;
      else hi = mid;
    }
    return hi;
  }

  function segmentsForHour(t0, t1, lat, lon) {
    const segs = [];
    let cur = t0;
    let day = isSunUp(cur + 1, lat, lon);
    while (cur < t1 - 1) {
      const flip = findNextFlip(cur, t1, lat, lon);
      if (flip == null) {
        segs.push({ t0: cur, t1: t1, day: day });
        break;
      }
      segs.push({ t0: cur, t1: flip, day: day });
      day = !day;
      cur = flip;
    }
    return segs;
  }

  /**
   * Night spans, in hours from the left edge of the charts. Each hour is a cell
   * centered on its time, so the first hour sits at 0.5.
   * @param {number[]} hourStarts - UTC ms per category index
   * @returns {{start: number, end: number}[]}
   */
  function nightBands(hourStarts, lat, lon) {
    const bands = [];
    const HOUR = 3600000;
    const edge = hourStarts[0] - HOUR / 2;
    for (let i = 0; i < hourStarts.length; i++) {
      const segs = segmentsForHour(edge + i * HOUR, edge + (i + 1) * HOUR, lat, lon);
      for (let s = 0; s < segs.length; s++) {
        if (segs[s].day) continue;
        const start = (segs[s].t0 - edge) / HOUR;
        const end = (segs[s].t1 - edge) / HOUR;
        const last = bands[bands.length - 1];
        if (last && start - last.end < 0.001) last.end = end;
        else bands.push({ start: start, end: end });
      }
    }
    return bands;
  }

  function formatDateRow(ms, timeZone) {
    try {
      return new Intl.DateTimeFormat("en-US", {
        timeZone: timeZone || "UTC",
        weekday: "short",
        month: "short",
        day: "numeric",
        year: "numeric",
      }).format(new Date(ms));
    } catch (e) {
      return "";
    }
  }

  /** Runs of hours that share a calendar date. */
  function dateRuns(hourStarts, timeZone) {
    const runs = [];
    for (let i = 0; i < hourStarts.length; i++) {
      const text = formatDateRow(hourStarts[i], timeZone);
      const last = runs[runs.length - 1];
      if (last && last.text === text) last.end = i;
      else runs.push({ text: text, start: i, end: i });
    }
    return runs;
  }

  /** Date labels in the space above the chart, clear of the number labels. */
  function createDateStripPlugin(hourStarts, timeZone) {
    const runs = dateRuns(hourStarts, timeZone);
    return {
      id: "betterWeatherDateStrip",
      afterDraw: function (chart) {
        const ctx = chart.ctx;
        const xScale = chart.scales.x;

        ctx.save();
        ctx.font =
          '600 12px system-ui, "Outfit", "Segoe UI", sans-serif';
        ctx.fillStyle = BetterWeatherTheme.color("--text");
        ctx.textAlign = "center";
        ctx.textBaseline = "top";
        for (let i = 0; i < runs.length; i++) {
          const mid =
            (xScale.getPixelForValue(runs[i].start) + xScale.getPixelForValue(runs[i].end)) / 2;
          /* A day with few hours is narrower than its label: keep it on the canvas */
          const half = ctx.measureText(runs[i].text).width / 2 + 2;
          ctx.fillText(runs[i].text, Math.min(Math.max(mid, half), chart.width - half), 5);
        }
        ctx.restore();
      },
    };
  }

  /**
   * Hourly wind vectors: anchored at the wind-speed point on the line; stem extends downstream
   * (NWS windDirection = FROM). Thin line + strokes near tip ~12 mph each (no arrowhead).
   */
  function createWindVectorPlugin(hourStarts, windDirectionFromDeg, windMph, windSpeedDatasetIndex) {
    windSpeedDatasetIndex = windSpeedDatasetIndex == null ? 0 : windSpeedDatasetIndex;
    return {
      id: "betterWeatherWindVectors",
      afterDatasetsDraw: function (chart) {
        if (!hourStarts || !hourStarts.length) return;
        if (!windDirectionFromDeg || !windDirectionFromDeg.length) return;
        const ctx = chart.ctx;
        const area = chart.chartArea;
        const yScale = chart.scales.y;
        if (!ctx || !area || !yScale) return;

        const metaSpeed = chart.getDatasetMeta(windSpeedDatasetIndex);
        if (!metaSpeed || metaSpeed.hidden || !metaSpeed.data) return;

        const n = hourStarts.length;
        let mphMax = isFinite(yScale.max) ? yScale.max : 40;
        if (mphMax <= 0) mphMax = 40;

        const DEG = Math.PI / 180;

        ctx.save();
        ctx.strokeStyle = BetterWeatherTheme.color("--text-muted");
        ctx.lineWidth = 1;
        ctx.lineJoin = "round";
        ctx.lineCap = "round";

        for (let i = 0; i < n; i++) {
          const dir = windDirectionFromDeg[i];
          if (dir == null || isNaN(dir)) continue;
          const mph = windMph[i];
          if (mph == null || isNaN(mph) || mph <= 0) continue;

          const pt = metaSpeed.data[i];
          if (!pt || typeof pt.x !== "number" || typeof pt.y !== "number") continue;
          const anchorX = pt.x;
          const anchorY = pt.y;
          if (anchorX < area.left - 2 || anchorX > area.right + 2) continue;
          if (anchorY < area.top - 2 || anchorY > area.bottom + 2) continue;

          const rad = Number(dir) * DEG;
          const ux = -Math.sin(rad);
          const uy = Math.cos(rad);
          const px = -uy;
          const py = ux;

          let len = 6 + Math.min(mph / Math.max(mphMax, 8), 1) * 20;
          len = Math.min(len, 26);

          const x0 = anchorX;
          const y0 = anchorY;
          let x1 = anchorX + ux * len;
          let y1 = anchorY + uy * len;

          const maxY = area.top + 2;
          if (y1 < maxY) {
            const scale = (anchorY - maxY) / (anchorY - y1);
            if (scale > 0 && scale < 1) {
              x1 = anchorX + ux * len * scale;
              y1 = anchorY + uy * len * scale;
            }
          }

          ctx.beginPath();
          ctx.moveTo(x0, y0);
          ctx.lineTo(x1, y1);
          ctx.stroke();

          const k = Math.min(6, Math.floor(mph / 12));
          const tickLen = 4;
          for (let t = 1; t <= k; t++) {
            const back = 3 + t * 3;
            const tx = x1 - ux * back;
            const ty = y1 - uy * back;
            ctx.beginPath();
            ctx.moveTo(tx, ty);
            ctx.lineTo(tx + px * tickLen, ty + py * tickLen);
            ctx.stroke();
          }
        }
        ctx.restore();
      },
    };
  }

  global.BetterWeatherChartPlugins = {
    nightBands: nightBands,
    createDateStripPlugin: createDateStripPlugin,
    createWindVectorPlugin: createWindVectorPlugin,
    isSunUp: isSunUp,
  };
})(typeof window !== "undefined" ? window : this);

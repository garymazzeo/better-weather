/* PROTOTYPE, never merge. Question: what should the radar section (#11) look like?
   Three variants on the real page, switchable with ?variant=A, B or C. */
import * as maplibregl from "../node_modules/maplibre-gl/dist/maplibre-gl.mjs";

const $ = (selector) => document.querySelector(selector);
const params = new URLSearchParams(location.search);
const VARIANTS = {
  E: "Hybrid, small controls on map",
  D: "Hybrid, controls below",
  A: "Controls below",
  B: "On the map",
  C: "List of times",
};
let variant = params.get("variant") in VARIANTS ? params.get("variant") : "E";
let imageCount = params.get("images") === "7" ? 7 : 13;

/* ---- Radar data ---- */

const REGIONS = { conus: 1, alaska: 1, hawaii: 1, carib: 1, guam: 1 };
function regionFor({ lat, lon }) {
  if (lon > 100) return "guam";
  if (lat > 50) return "alaska";
  if (lon < -150) return "hawaii";
  if (lat < 20 && lon > -70) return "carib";
  return "conus";
}
const wms = (region) =>
  `https://opengeo.ncep.noaa.gov/geoserver/${region}/${region}_bref_qcd/ows?service=WMS`;
const tileUrl = (region, time) =>
  wms(region) +
  `&version=1.1.1&request=GetMap&layers=${region}_bref_qcd&styles=&srs=EPSG:3857` +
  "&bbox={bbox-epsg-3857}&width=512&height=512&format=image/png&transparent=true" +
  `&time=${encodeURIComponent(time)}`;

async function loadTimes(region) {
  const res = await fetch(wms(region) + "&version=1.3.0&request=GetCapabilities");
  const xml = new DOMParser().parseFromString(await res.text(), "text/xml");
  const all = xml.querySelector('Dimension[name="time"]').textContent.trim().split(",");
  const latest = Date.parse(all.at(-1));
  const step = 3600000 / (imageCount - 1);
  const wanted = Array.from({ length: imageCount }, (_, i) => latest - (imageCount - 1 - i) * step);
  const nearest = (ms) =>
    all.reduce((a, b) => (Math.abs(Date.parse(b) - ms) < Math.abs(Date.parse(a) - ms) ? b : a));
  return [...new Set(wanted.map(nearest))];
}

/* ---- Map and playback, shared by the variants ---- */

let map, place, region, marker;
let isStyleReady = false;
let times = [];
let frame = 0;
let isPlaying = false;
let isWaiting = false;
let timer;
let draw = () => {};

const isDark = () => window.protoTheme.matches;
const styleUrl = () => `https://tiles.openfreemap.org/styles/${isDark() ? "dark" : "positron"}`;

/** OpenFreeMap's dark labels can't be read over radar, and its black doesn't match the page. */
function adjustDarkMap() {
  map.setPaintProperty("background", "background-color", "#1f2b38");
  map.setPaintProperty("water", "fill-color", "#0c1219");
  for (const layer of map.getStyle().layers) {
    if (layer.type !== "symbol") continue;
    map.setPaintProperty(layer.id, "text-color", "#f4f8fc");
    map.setPaintProperty(layer.id, "text-halo-color", "#0c1219");
    map.setPaintProperty(layer.id, "text-halo-width", 1.6);
    map.setPaintProperty(layer.id, "text-halo-blur", 0);
  }
}

const firstBoundary = () => ["boundary_3", "boundary_state"].find((layer) => map.getLayer(layer));

/** Lines drawn over the radar, to show where you are once it covers the map. */
let isSmooth = params.get("smooth") !== "0";
const LINES = ["No lines", "Highways", "Highways + main roads"];
let lines = params.has("lines") ? Number(params.get("lines")) : 2;
function addLines() {
  if (!lines) return;
  const [ink, halo] = isDark() ? ["#f4f8fc", "#0c1219"] : ["#27323e", "#ffffff"];
  const add = (id, type, sourceLayer, filter, paint, minzoom = 0) =>
    map.addLayer(
      { id, type, source: "openmaptiles", "source-layer": sourceLayer, filter, paint, minzoom, layout: { "line-join": "round", "line-cap": "butt" } },
      firstBoundary()
    );
  const width = (...stops) => ["interpolate", ["linear"], ["zoom"], ...stops];
  const road = (id, classes, minzoom, core, opacity) => {
    const filter = ["match", ["get", "class"], classes, true, false];
    add(id + "-halo", "line", "transportation", filter,
      { "line-color": halo, "line-opacity": opacity * 0.75, "line-width": width(...core.map((n, i) => (i % 2 ? n + 1.6 : n))) }, minzoom);
    add(id, "line", "transportation", filter,
      { "line-color": ink, "line-opacity": opacity, "line-width": width(...core) }, minzoom);
  };
  add("over-water", "line", "water", ["!=", ["get", "class"], "swimming_pool"], { "line-color": ink, "line-opacity": 0.45, "line-width": 0.7 });
  add("over-county", "line", "boundary", ["==", ["get", "admin_level"], 6],
    { "line-color": ink, "line-opacity": 0.6, "line-width": 1, "line-dasharray": [4, 3] });
  if (lines === 2) {
    road("over-secondary", ["secondary"], 10, [10, 0.4, 12, 1], 0.6);
    road("over-primary", ["primary"], 8, [8, 0.4, 11, 1.2], 0.75);
  }
  road("over-trunk", ["trunk"], 5, [5, 0.4, 8, 1, 11, 1.8], 0.85);
  road("over-motorway", ["motorway"], 4, [4, 0.6, 7, 1.4, 11, 2.6], 0.95);

  /* The map's own signs only show closer in, and the dark style has none */
  ["highway-shield-us-interstate", "road_shield_us"].forEach((id) => {
    if (map.getLayer(id)) map.removeLayer(id);
  });
  const sign = (id, networks, minzoom, spacing) =>
    map.addLayer(
      {
        id, type: "symbol", source: "openmaptiles", "source-layer": "transportation_name", minzoom,
        filter: ["all", ["match", ["get", "network"], networks, true, false], ["<=", ["get", "ref_length"], 3]],
        layout: {
          "icon-image": ["concat", ["get", "network"], "_", ["get", "ref_length"]],
          "icon-size": 1.15,
          "icon-rotation-alignment": "viewport",
          "text-rotation-alignment": "viewport",
          "symbol-placement": "line",
          "symbol-spacing": spacing,
          "text-field": ["to-string", ["get", "ref"]],
          "text-font": ["Noto Sans Regular"],
          "text-size": 11,
          "icon-padding": 12,
        },
      },
      /* Under the town names, which win if there isn't room for both */
      map.getStyle().layers.find((layer) => /^(label_other|place_other)$/.test(layer.id))?.id
    );
  sign("sign-other", lines === 2 ? ["us-highway", "us-state"] : ["us-highway"], 8, 350);
  sign("sign-interstate", ["us-interstate"], 6, 300);
}

function addFrame(i) {
  if (!isStyleReady) return;
  const id = "radar-" + i;
  if (!map.getSource(id)) {
    map.addSource(id, {
      type: "raster",
      tiles: [tileUrl(region, times[i])],
      tileSize: 512,
      /* The data is a 1 km grid, which zoom 6 already shows nearly in full. Enlarging those images
         in the browser blends the squares, and zooming in needs no new images. */
      maxzoom: isSmooth ? 6 : 11,
      attribution: "Radar: NOAA/NWS",
    });
  }
  if (!map.getLayer(id)) {
    const before = map.getLayer("over-water") ? "over-water" : firstBoundary();
    map.addLayer(
      {
        id,
        type: "raster",
        source: id,
        paint: { "raster-opacity": 0, "raster-opacity-transition": { duration: 0 }, "raster-fade-duration": 0, "raster-resampling": isSmooth ? "linear" : "nearest" },
      },
      before
    );
  }
}
function showFrame(i) {
  frame = i;
  addFrame(i);
  times.forEach((_, n) => {
    if (map.getLayer("radar-" + n)) {
      map.setPaintProperty("radar-" + n, "raster-opacity", n === i ? 0.8 : 0);
    }
  });
  draw();
}
const isFrameReady = (i) => map.getSource("radar-" + i) && map.isSourceLoaded("radar-" + i);

function pause() {
  isPlaying = isWaiting = false;
  clearTimeout(timer);
  draw();
}
function play() {
  isPlaying = true;
  times.forEach((_, i) => addFrame(i));
  if (frame === times.length - 1) showFrame(0);
  tick();
}
function tick() {
  clearTimeout(timer);
  if (!isPlaying) return;
  isWaiting = !isFrameReady(frame);
  draw();
  const speed = 3500 / times.length;
  timer = setTimeout(
    () => {
      if (!isWaiting) showFrame((frame + 1) % times.length);
      tick();
    },
    isWaiting ? 100 : frame === times.length - 1 ? 1600 : speed
  );
}

const clock = (time) =>
  new Date(time).toLocaleTimeString([], {
    timeZone: place.timeZone,
    hour: "numeric",
    minute: "2-digit",
  });
const zone = () =>
  new Intl.DateTimeFormat("en-US", { timeZone: place.timeZone, timeZoneName: "short" })
    .formatToParts(new Date())
    .find((part) => part.type === "timeZoneName").value;
function age(i) {
  if (i === times.length - 1) return "Latest";
  return Math.round((Date.parse(times.at(-1)) - Date.parse(times[i])) / 60000) + " min earlier";
}

/* ---- Pieces ---- */

const PLAY = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>';
const PAUSE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5h4v14H7zM13 5h4v14h-4z"/></svg>';
const playButton = '<button type="button" class="pr-play" data-play></button>';
const slider = '<input type="range" class="pr-slider" data-slider min="0" step="1" aria-label="Radar time" />';
const LEVELS = [
  ["Very light", "under 20", "#5da5ca"],
  ["Light", "20–35", "#0db812"],
  ["Moderate", "35–50", "#f3c71b"],
  ["Heavy", "50–60", "#d40707"],
  ["Extreme", "60+", "#c14dfb"],
];
const legendBar = `
  <div class="pr-legend" role="img" aria-label="Colors from blue, very light, through green, yellow and red to purple, extreme">
    <div class="pr-legend__bar"></div>
    <div class="pr-legend__words"><span style="left:0">Very light</span><span style="left:21.4%">Light</span><span style="left:42.9%">Moderate</span><span style="left:64.3%">Heavy</span><span style="left:78.6%">Extreme</span></div>
    <div class="pr-legend__numbers"><span style="left:21.4%">20</span><span style="left:42.9%">35</span><span style="left:64.3%">50</span><span style="left:78.6%">60</span><span style="right:0">dBZ</span></div>
  </div>`;

const titleBox = '<div class="pr-float pr-float--title"><h2>Radar</h2><p class="pr-big" data-clock></p></div>';
const legendToggle = `
  <div class="pr-key">
    <ul class="pr-float pr-key__list" id="pr-key-list" hidden>${LEVELS.toReversed()
      .map(([word, dbz, color]) => `<li><i style="background:${color}"></i>${word}<small>${dbz} dBZ</small></li>`)
      .join("")}</ul>
    <button type="button" class="pr-float pr-key__button" data-key aria-expanded="false" aria-controls="pr-key-list">
      <i aria-hidden="true"></i>Legend</button>
  </div>`;
/* OpenStreetMap wants the credit on or beside the map. It can fold after 5 seconds, or once
   someone uses the map, if a button still opens it. */
const credits = `
  <div class="pr-credits"><p id="pr-credits-text"><a href="https://openfreemap.org">OpenFreeMap</a> © <a href="https://www.openmaptiles.org/">OpenMapTiles</a>
    Data from <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a></p>
    <button type="button" data-credits aria-label="Map credits" aria-expanded="true" aria-controls="pr-credits-text">
      <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.2v.6"/></svg></button>
  </div>`;
function showCredits(isShown) {
  const button = $("[data-credits]");
  if (!button) return;
  button.setAttribute("aria-expanded", isShown);
  $("#pr-credits-text").hidden = !isShown;
}

/* ---- Variants ---- */

const layouts = {
  /* B's big map and time, with the controls centered under the card */
  D: {
    html: `
      <div class="pr-card"><div class="pr-map" data-map></div>${titleBox}${legendToggle}</div>
      <div class="pr-under">${playButton}${slider}</div>
      ${credits}`,
  },
  /* The same, but with small controls on the map */
  E: {
    html: `
      <div class="pr-card"><div class="pr-map" data-map></div>${titleBox}${legendToggle}
        <div class="pr-float pr-small">${playButton}${slider}</div></div>
      ${credits}`,
  },
  /* Reads top to bottom: map, then time, then colors. Nothing covers the map. */
  A: {
    html: `
      <h2 class="panel__title">Radar</h2>
      <p class="panel__sub"><span data-clock></span> · <span data-age></span></p>
      <div class="pr-map" data-map></div>
      <div class="pr-controls">${playButton}
        <div class="pr-track">${slider}<div class="pr-ends"><span>1 hour earlier</span><span>Latest</span></div></div>
      </div>
      ${legendBar}`,
  },
  /* The map is the whole card, like a weather app. Everything floats on it. */
  B: {
    html: `
      <div class="pr-map" data-map></div>
      <div class="pr-float pr-float--title"><h2>Radar</h2><p class="pr-big" data-clock></p><p data-age></p></div>
      <div class="pr-float pr-float--bar">${playButton}${slider}</div>
      <ul class="pr-float pr-float--legend" aria-label="Colors">${LEVELS.toReversed()
        .map(([word, , color]) => `<li><i style="background:${color}"></i>${word}</li>`)
        .join("")}</ul>`,
  },
  /* Times are a list to tap, beside the map or under it on a phone. No slider. */
  C: {
    html: `
      <h2 class="panel__title">Radar</h2>
      <p class="panel__sub">Tap a time, or play the past hour</p>
      <div class="pr-split">
        <div class="pr-map" data-map></div>
        <div class="pr-side">
          ${'<button type="button" class="btn btn--secondary pr-play-wide" data-play-wide></button>'}
          <div class="pr-times" data-times role="group" aria-label="Radar time"></div>
        </div>
      </div>
      <ul class="pr-levels" aria-label="Colors">${LEVELS.map(
        ([word, dbz, color]) =>
          `<li><i style="background:${color}"></i><span>${word}</span><small>${dbz} dBZ</small></li>`
      ).join("")}</ul>`,
  },
};

function render() {
  pause();
  isStyleReady = false;
  const view = map && { center: map.getCenter(), zoom: map.getZoom() };
  if (map) map.remove();
  map = null;
  const root = $("#prototype-radar");
  const isHybrid = "DE".includes(variant);
  root.className = (isHybrid ? "forecast-section" : "panel") + " pr pr--" + variant;
  root.innerHTML = layouts[variant].html;
  const all = (selector) => root.querySelectorAll(selector);

  draw = () => {
    if (!times.length) return;
    const at = clock(times[frame]) + " " + zone();
    all("[data-clock]").forEach((el) => (el.textContent = at));
    all("[data-age]").forEach((el) => (el.textContent = isWaiting ? "Loading images…" : age(frame)));
    all("[data-play]").forEach((el) => {
      el.classList.toggle("pr-play--waiting", isWaiting);
      const label = isPlaying ? "Pause" : "Play the past hour";
      if (el.getAttribute("aria-label") === label) return;
      el.innerHTML = isPlaying ? PAUSE : PLAY;
      el.setAttribute("aria-label", label);
    });
    all("[data-play-wide]").forEach((el) => (el.textContent = isPlaying ? "Pause" : "Play"));
    all("[data-slider]").forEach((el) => {
      el.max = times.length - 1;
      el.value = frame;
      el.setAttribute("aria-valuetext", at + ", " + age(frame));
    });
    all("[data-times]").forEach((el) => {
      if (el.children.length !== times.length) {
        el.innerHTML = times
          .map((time, i) => `<button type="button" data-time="${i}"><b>${clock(time)}</b><span>${age(i)}</span></button>`)
          .join("");
        el.scrollLeft = el.scrollWidth;
      }
      [...el.children].forEach((button, i) => button.setAttribute("aria-pressed", i === frame));
    });
  };

  root.onclick = (e) => {
    const credit = e.target.closest("[data-credits]");
    if (credit) return showCredits(credit.getAttribute("aria-expanded") !== "true");
    const key = e.target.closest("[data-key]");
    if (key) {
      const isOpen = key.getAttribute("aria-expanded") !== "true";
      key.setAttribute("aria-expanded", isOpen);
      $("#pr-key-list").hidden = !isOpen;
      return;
    }
    if (e.target.closest("[data-play], [data-play-wide]")) return isPlaying ? pause() : play();
    const button = e.target.closest("[data-time]");
    if (button) {
      pause();
      showFrame(Number(button.dataset.time));
    }
  };
  root.oninput = (e) => {
    if (!e.target.matches("[data-slider]")) return;
    /* Read first: pause redraws the slider */
    const chosen = Number(e.target.value);
    pause();
    times.forEach((_, i) => addFrame(i));
    showFrame(chosen);
  };

  map = new maplibregl.Map({
    container: root.querySelector("[data-map]"),
    style: styleUrl(),
    center: view?.center ?? [place.lon, place.lat],
    zoom: view?.zoom ?? 6.3,
    minZoom: 3,
    maxZoom: 11,
    cooperativeGestures: true,
    dragRotate: false,
    pitchWithRotate: false,
    attributionControl: isHybrid ? false : { compact: true },
  });
  window.protoMap = map;
  /* Credits show for 5 seconds, then fold into the (i) button */
  const mapNow = map;
  setTimeout(() => {
    if (mapNow === map) root.querySelector(".maplibregl-ctrl-attrib")?.classList.remove("maplibregl-compact-show");
  }, 5000);
  if (isHybrid) {
    /* 5 seconds from when the credits are on screen, not from when they load */
    new IntersectionObserver((entries, observer) => {
      if (!entries[0].isIntersecting) return;
      observer.disconnect();
      setTimeout(() => mapNow === map && showCredits(false), 5000);
    }).observe($(".pr-credits"));
    map.on("dragstart", () => showCredits(false));
  }
  root.classList.toggle("pr--dark", isDark());
  map.touchZoomRotate.disableRotation();
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
  marker = new maplibregl.Marker({ color: "#1b5fae" }).setLngLat([place.lon, place.lat]).addTo(map);
  map.on("style.load", () => {
    isStyleReady = true;
    if (isDark()) adjustDarkMap();
    addLines();
    if (times.length) showFrame(frame);
    if (isPlaying) times.forEach((_, i) => addFrame(i));
  });
  draw();
}

async function openPlace() {
  place = window.protoLocation;
  region = regionFor(place);
  times = await loadTimes(region);
  frame = times.length - 1;
  if (map) {
    map.remove();
    map = null;
  }
  render();
}

window.protoTheme.addEventListener("change", () => {
  $("#prototype-radar").classList.toggle("pr--dark", isDark());
  isStyleReady = false;
  if (map) map.setStyle(styleUrl(), { diff: false });
});

/* Map code and images wait until the section is close to the screen */
let isNear = false;
new IntersectionObserver(
  (entries, observer) => {
    if (!entries.some((entry) => entry.isIntersecting)) return;
    observer.disconnect();
    isNear = true;
    if (window.protoLocation) openPlace();
  },
  { rootMargin: "400px" }
).observe($("#prototype-radar"));
window.addEventListener("proto-location", () => {
  const next = window.protoLocation;
  const isSame = place && next.lat === place.lat && next.lon === place.lon;
  if (isNear && !isSame) openPlace();
});

/* ---- Prototype bar ---- */

const bar = document.createElement("div");
bar.className = "pr-bar";
bar.innerHTML = `
  <button data-step="-1" aria-label="Previous layout">←</button><strong></strong><button data-step="1" aria-label="Next layout">→</button>
  <button data-dark>Light / dark</button><button data-images></button><button data-lines></button><button data-smooth></button><button data-rain>Find rain</button>`;
document.body.append(bar);
function setParams() {
  params.set("variant", variant);
  params.set("images", imageCount);
  params.set("lines", lines);
  params.set("smooth", isSmooth ? 1 : 0);
  history.replaceState(null, "", "?" + params);
  bar.querySelector("strong").textContent = `${variant}: ${VARIANTS[variant]}`;
  bar.querySelector("[data-images]").textContent = imageCount + " images";
  bar.querySelector("[data-lines]").textContent = LINES[lines];
  bar.querySelector("[data-smooth]").textContent = isSmooth ? "Smooth" : "Squares";
}
function step(by) {
  const keys = Object.keys(VARIANTS);
  variant = keys[(keys.indexOf(variant) + by + keys.length) % keys.length];
  setParams();
  if (map) render();
}
bar.onclick = (e) => {
  const button = e.target.closest("button");
  if (!button) return;
  if (button.dataset.step) step(Number(button.dataset.step));
  if ("dark" in button.dataset) window.protoSetDark(!isDark());
  if ("images" in button.dataset) {
    imageCount = imageCount === 7 ? 13 : 7;
    setParams();
    if (map) openPlace();
  }
  if ("smooth" in button.dataset) {
    isSmooth = !isSmooth;
    setParams();
    if (map) render();
  }
  if ("lines" in button.dataset) {
    lines = (lines + 1) % LINES.length;
    setParams();
    if (map) render();
  }
  if ("rain" in button.dataset) findRain(button);
};
document.addEventListener("keydown", (e) => {
  if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
  if (e.target.closest("input, textarea, [tabindex], .maplibregl-map, dialog")) return;
  step(e.key === "ArrowLeft" ? -1 : 1);
});
setParams();

/** Move the whole page to the place with the most radar echo right now. */
async function findRain(button) {
  button.textContent = "Looking…";
  const [west, south, east, north] = [-13900000, 2900000, -7450000, 6250000];
  const [w, h, cell] = [640, 332, 20];
  const image = new Image();
  image.crossOrigin = "anonymous";
  image.src =
    wms("conus") +
    `&version=1.1.1&request=GetMap&layers=conus_bref_qcd&styles=&srs=EPSG:3857&bbox=${west},${south},${east},${north}` +
    `&width=${w}&height=${h}&format=image/png&transparent=true`;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const context = canvas.getContext("2d");
  context.drawImage(image, 0, 0);
  const cells = [];
  for (let y = 0; y + cell <= h; y += cell) {
    for (let x = 0; x + cell <= w; x += cell) {
      const { data } = context.getImageData(x, y, cell, cell);
      let score = 0;
      for (let i = 0; i < data.length; i += 4) {
        const [r, g, b, a] = data.slice(i, i + 4);
        if (a && g > b + 40) score += r > 200 ? 6 : 1;
        else if (a && r > 160 && g < 80) score += 10;
      }
      cells.push({ score, x: x + cell / 2, y: y + cell / 2 });
    }
  }
  cells.sort((a, b) => b.score - a.score);
  for (const { x, y } of cells.slice(0, 8)) {
    const mx = west + (x / w) * (east - west);
    const my = north - (y / h) * (north - south);
    const lon = (mx / 20037508.34) * 180;
    const lat = (Math.atan(Math.sinh((my / 20037508.34) * Math.PI)) * 180) / Math.PI;
    const res = await fetch(`api/points.php?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}`);
    const points = await res.json().catch(() => null);
    if (!res.ok || !points?.properties?.forecast) continue;
    localStorage.setItem(
      "better-weather-location",
      JSON.stringify({ lat: +lat.toFixed(4), lon: +lon.toFixed(4), zip: "", city: "", state: "" })
    );
    location.reload();
    return;
  }
  button.textContent = "No rain found";
}

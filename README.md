# Better Weather

Minimal static front-end (HTML/CSS/vanilla JavaScript) with **Chart.js**, backed by a small **PHP** proxy to the [National Weather Service API](https://www.weather.gov/documentation/services-web-api). Hourly charts use **`forecastGridData`** (temperature, dewpoint, wind chill, wind, humidity, sky cover, precip, and decoded weather) with day/night shading via **[SunCalc](https://github.com/mourner/suncalc)** (vendored). Twelve-hour narrative cards still use the standard grid `forecast` endpoint. Data covers roughly the **next seven days**. Record and average highs and lows come from **[ACIS](https://www.rcc-acis.org/)**: the nearest long-running station with both if one is close, or else the nearest official NWS climate site. Averages are for 1991–2020; without them, only records are shown. The browser requests these directly, so ACIS receives the approximate search area, not the exact location. The browser saves the last location's station, records and averages, and requests only new dates.

The **Radar** section shows the past hour of [NWS radar](https://opengeo.ncep.noaa.gov/geoserver/) on a map drawn by **[MapLibre GL JS](https://maplibre.org/)** (vendored), with a base map from **[OpenFreeMap](https://openfreemap.org/)**. It loads only when it is close to being on screen. Visitors' browsers request radar images directly from NOAA, and map tiles directly from OpenFreeMap, so both can see roughly which area is viewed. OpenFreeMap is free and needs no key, but could end without notice. Its address, layer names and the map's colors are in `js/radarStyle.js`.

## Requirements

- **PHP 8+** with the **curl** extension (`php -m | grep curl`)
- **Node.js** (optional, only to run the tests and lint, or to install or update Chart.js, SunCalc, MapLibre and the font, which `npm install` copies into `js/vendor/` and `fonts/`)

## Local development

From the project root:

```bash
npm install
npm run serve
```

Open `http://127.0.0.1:8080/`. The PHP server serves `index.html` and `/api/*.php` on the same origin so `fetch` works without a separate proxy.

Use **Use my location** (HTTPS or localhost) or enter a **ZIP code**, or **city** and **state** (U.S.), then **Load forecast**.

Light and dark themes follow the system setting. Theme colors, including the chart series, are custom properties at the top of `css/styles.css`. Run `npm test` to check their contrast.

Run `npm run lint` to check the scripts in `js/`. It rejects `var`, and `let` where `const` would do.

After updating MapLibre, set the new version in `js/radarMap.js`, which puts it in the files' addresses so that browsers don't keep the old ones. `npm test` fails if it doesn't match.

## Deployment

Build is the repo itself: deploy `index.html`, `icon.svg`, `css/`, `fonts/`, `js/` (including all of `js/vendor/`), and `api/*.php` (including `geocode.php` for ZIP/city lookup) to a host that runs PHP (Apache, nginx + php-fpm, etc.) with the document root pointing at this tree.

## License

ISC (see `package.json`). The Outfit font in `fonts/` has its own license, `fonts/OFL.txt`, and so does MapLibre, `js/vendor/maplibre-gl.LICENSE.txt`.

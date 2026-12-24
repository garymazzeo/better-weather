# Redesign prototype

Throwaway mockup for issues #6, #15 and #16. **Do not merge this branch into `main`**: merging deploys to the live site.

![Desktop, phone light and phone dark](screenshot.jpg)

The issues are the spec. Where the mockup and an issue disagree, follow the issue.

## Start here for charts: `chart-comparison.html`

The same charts drawn with Chart.js (the version in `js/vendor/`) and with hand-written SVG. The app is staying on Chart.js, so adapt that side for #16. To run it from this branch, use `npm run serve` and open `/prototype/redesign/chart-comparison.html`.

- `drawChartJs()`: chart options, line styles, night shading, marker, rings and number labels
- `placeLabels()`: number labels that don't overlap
- `select()`: one selected hour shared by every chart and legend
- `readColors()` and `build()`: redrawing when the theme changes (#15)

The slider, mouse hover, synced scrolling and dark mode were tested in a desktop browser. Touch was not.

## Files

- `chart-comparison.html`: the working chart comparison above
- `Main.dc.html`: the whole design, markup and logic
- `PhoneLight.dc.html`, `PhoneDark.dc.html`: `Main` at 390px wide with a fixed theme
- `canvas.json`: canvas layout only

The `.dc.html` files are in a design tool's format and need its `support.js`, so they don't run on their own. Read them as source.

## Worth adapting from the full mockup

All in `Main.dc.html`. For chart behavior, prefer `chart-comparison.html`:

- **Number label placement** (#16): in `renderVals()`, the loop that builds `labels`. It tries above, then below each line, and skips a label that fits in neither place.
- **Selected hour** (#16): `pick()` holds one shared hour and scrolls the charts to keep the marker in view. `at()` turns a pointer position into an hour.
- **Synced scrolling** (#16): the `scroll` handler on each chart.
- **Theme values** (#15): the `c` and `pals` objects, and the `prefers-color-scheme` listener in `componentDidMount()`.
- **Spacing and card styles** (#6): the inline styles on each section.

## Do not copy

- The hand-drawn SVG charts. The app is staying on Chart.js for now.
- The sample data, or the 72-hour limit. The app shows about seven days of live data.
- The wording. Headings and labels were shortened for the mockup, and changing them is out of scope.
- The missing pieces: thunder and wintry precipitation charts, wind barbs and date labels must stay in the app.

The controls in the `.dc.html` mockup were not tested in a browser, so check their behavior against the issues.

## Precipitation by type: `precipitation-by-type.html`

One row per forecast precipitation type, with hourly likelihood bars and block totals. Open the file in a browser. Add `#ice` to the address to start on the ice storm.

![Snow, then rain in Spokane](precipitation-snow-rain.png)

- The Spokane example is a real NWS forecast from 2026-12-23. **The ice storm is made up.**
- The bars are hand-drawn SVG. The app is staying on Chart.js, so follow the layout and wording, not the drawing code.
- It squeezes 36 hours into the page width. The app's charts scroll sideways instead.
- The layout was checked in a desktop browser in light mode. Phones, dark mode and touch were not.

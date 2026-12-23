# Redesign prototype

Throwaway mockup for issues #6, #15 and #16. **Do not merge this branch into `main`**: merging deploys to the live site.

![Desktop, phone light and phone dark](screenshot.jpg)

The issues are the spec. Where the mockup and an issue disagree, follow the issue.

## Files

- `Main.dc.html`: the whole design, markup and logic
- `PhoneLight.dc.html`, `PhoneDark.dc.html`: `Main` at 390px wide with a fixed theme
- `canvas.json`: canvas layout only

These files are in a design tool's format and need its `support.js`, so they don't run on their own. Read them as source.

## Worth adapting

All in the `Component` class in `Main.dc.html`:

- **Number label placement** (#16): in `renderVals()`, the loop that builds `labels`. It tries above, then below each line, and skips a label that fits in neither place.
- **Selected hour** (#16): `pick()` holds one shared hour and scrolls the charts to keep the marker in view. `at()` turns a pointer position into an hour.
- **Synced scrolling** (#16): the `scroll` handler on each chart.
- **Theme values** (#15): the `c` and `pals` objects, and the `prefers-color-scheme` listener in `componentDidMount()`.
- **Spacing and card styles** (#6): the inline styles on each section.

## Do not copy

- The hand-drawn SVG charts. The app uses Chart.js.
- The sample data, or the 72-hour limit. The app shows about seven days of live data.
- The wording. Headings and labels were shortened for the mockup, and changing them is out of scope.
- The missing pieces: thunder and wintry precipitation charts, wind barbs and date labels must stay in the app.

The slider, hover, tap and snapping were not tested in a browser, so check their behavior against the issues.

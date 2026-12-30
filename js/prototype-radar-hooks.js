/* PROTOTYPE, never merge. Runs before the app: reports the location the app loads, and
   lets the prototype bar switch the page between light and dark. */
(function () {
  const realFetch = window.fetch;
  window.fetch = function (url, options) {
    const reply = realFetch.call(window, url, options);
    if (String(url).includes("points.php")) {
      const query = new URL(url, location.href).searchParams;
      reply
        .then((res) => res.clone().json())
        .then((points) => {
          const near = points.properties.relativeLocation.properties;
          window.protoLocation = {
            lat: Number(query.get("lat")),
            lon: Number(query.get("lon")),
            timeZone: points.properties.timeZone,
            name: near.city + ", " + near.state,
          };
          window.dispatchEvent(new Event("proto-location"));
        })
        .catch(() => {});
    }
    return reply;
  };

  const DARK = "(prefers-color-scheme: dark)";
  const realMatchMedia = window.matchMedia.bind(window);
  const system = realMatchMedia(DARK);
  const theme = new EventTarget();
  let forced = null;
  Object.defineProperty(theme, "matches", { get: () => forced ?? system.matches });
  system.addEventListener("change", () => theme.dispatchEvent(new Event("change")));
  window.matchMedia = (query) => (query === DARK ? theme : realMatchMedia(query));
  window.protoTheme = theme;
  const darkRules = [];
  window.protoSetDark = function (isDark) {
    if (!darkRules.length) {
      for (const sheet of document.styleSheets) {
        for (const rule of sheet.cssRules) {
          if (rule.media && rule.media.mediaText === DARK) darkRules.push(rule);
        }
      }
    }
    forced = isDark;
    darkRules.forEach((rule) => (rule.media.mediaText = isDark ? "all" : "not all"));
    document.documentElement.style.colorScheme = isDark ? "dark" : "light";
    theme.dispatchEvent(new Event("change"));
  };
})();

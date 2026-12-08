// Set the colour theme before the page draws, so it never flashes the wrong one.
// Dark unless the person chose Light or Match system (see src/theme.ts).
(function () {
  var pref = "dark";
  try {
    pref = localStorage.getItem("scottpdf.theme") || "dark";
  } catch (e) {}
  var dark = pref === "system" ? window.matchMedia("(prefers-color-scheme: dark)").matches : pref !== "light";
  document.documentElement.setAttribute("data-theme", dark ? "dark" : "light");
})();

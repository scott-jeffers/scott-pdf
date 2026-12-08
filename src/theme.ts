// Colour theme: Dark (the default), Light, or Match system. public/theme.js applies
// the saved choice before the page draws; this keeps it up to date afterwards.

export type ThemePref = "dark" | "light" | "system";

const KEY = "scottpdf.theme";
const system = window.matchMedia("(prefers-color-scheme: dark)");
const listeners = new Set<(pref: ThemePref, dark: boolean) => void>();

export function themePref(): ThemePref {
  try {
    const v = localStorage.getItem(KEY);
    return v === "light" || v === "system" ? v : "dark";
  } catch {
    return "dark";
  }
}

export function isDark(): boolean {
  return document.documentElement.getAttribute("data-theme") === "dark";
}

function apply(): void {
  const pref = themePref();
  const dark = pref === "system" ? system.matches : pref === "dark";
  document.documentElement.setAttribute("data-theme", dark ? "dark" : "light");
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", dark ? "#1c1b1a" : "#fbfaf8");
  for (const fn of listeners) fn(pref, dark);
}

export function setThemePref(pref: ThemePref): void {
  try {
    localStorage.setItem(KEY, pref);
  } catch {
    /* storage unavailable: applies for this visit */
  }
  apply();
}

export function onThemeChange(fn: (pref: ThemePref, dark: boolean) => void): void {
  listeners.add(fn);
  fn(themePref(), isDark());
}

system.addEventListener("change", () => themePref() === "system" && apply());
apply();

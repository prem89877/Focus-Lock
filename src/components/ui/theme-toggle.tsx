"use client";

import { useSyncExternalStore } from "react";

import { parseTheme, THEME_KEY, THEMES, type Theme } from "../../lib/theme.ts";

const CHANGE = "focuslock-theme-change";
// Keeps the choice for this page when storage is blocked.
let memory: Theme = "system";

function read(): Theme {
  try {
    return parseTheme(localStorage.getItem(THEME_KEY));
  } catch {
    return memory;
  }
}

function apply() {
  const theme = read();
  const dark = theme === "dark" || (theme === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.setAttribute("data-theme", dark ? "dark" : "light");
}

/** Also follows system changes and choices made in other tabs. */
function subscribe(notify: () => void) {
  const media = matchMedia("(prefers-color-scheme: dark)");
  const update = () => {
    apply();
    notify();
  };
  media.addEventListener("change", update);
  addEventListener("storage", update);
  addEventListener(CHANGE, update);
  return () => {
    media.removeEventListener("change", update);
    removeEventListener("storage", update);
    removeEventListener(CHANGE, update);
  };
}

function choose(theme: Theme) {
  memory = theme;
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {}
  dispatchEvent(new Event(CHANGE));
}

export function ThemeToggle() {
  const current = useSyncExternalStore<Theme | null>(subscribe, read, () => null);
  return (
    <div className="theme-toggle glass" role="group" aria-label="Colour theme">
      {THEMES.map((theme) => (
        <button key={theme} type="button" aria-pressed={current === theme} onClick={() => choose(theme)}>
          {theme.charAt(0).toUpperCase() + theme.slice(1)}
        </button>
      ))}
    </div>
  );
}

"use client";

import { useSyncExternalStore, type MouseEvent } from "react";
import { flushSync } from "react-dom";

import { revealOrigin, revealTheme } from "../../lib/theme-reveal.ts";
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

function resolve(theme: Theme): "light" | "dark" {
  const dark = theme === "dark" || (theme === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
  return dark ? "dark" : "light";
}

function apply() {
  document.documentElement.setAttribute("data-theme", resolve(read()));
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

/** Animates only when the colours really change, e.g. not for System while already matching. */
function pick(theme: Theme, event: MouseEvent<HTMLButtonElement>) {
  if (resolve(theme) === document.documentElement.getAttribute("data-theme")) {
    choose(theme);
    return;
  }
  const origin = revealOrigin(event, event.currentTarget.getBoundingClientRect());
  // flushSync: the pressed button must be updated inside the new snapshot.
  revealTheme(origin, () => flushSync(() => choose(theme)));
}

export function ThemeToggle() {
  const current = useSyncExternalStore<Theme | null>(subscribe, read, () => null);
  return (
    <div className="theme-toggle glass" role="group" aria-label="Colour theme">
      {THEMES.map((theme) => (
        <button key={theme} type="button" aria-pressed={current === theme} onClick={(event) => pick(theme, event)}>
          {theme.charAt(0).toUpperCase() + theme.slice(1)}
        </button>
      ))}
    </div>
  );
}

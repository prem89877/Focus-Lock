import assert from "node:assert/strict";
import { test } from "node:test";

import { parseTheme, THEME_SCRIPT } from "../src/lib/theme.ts";

function run(stored: string | null | Error, systemDark: boolean) {
  let applied = "";
  const storage = {
    getItem: () => {
      if (stored instanceof Error) throw stored;
      return stored;
    },
  };
  const document = { documentElement: { setAttribute: (_: string, value: string) => (applied = value) } };
  new Function("localStorage", "matchMedia", "document", THEME_SCRIPT)(storage, () => ({ matches: systemDark }), document);
  return applied;
}

test("invalid or missing preference means system", () => {
  assert.equal(parseTheme(null), "system");
  assert.equal(parseTheme("blue"), "system");
  assert.equal(parseTheme("dark"), "dark");
});

test("head script applies the saved or system theme", () => {
  assert.equal(run("dark", false), "dark");
  assert.equal(run("light", true), "light");
  assert.equal(run("system", true), "dark");
  assert.equal(run(null, false), "light");
  assert.equal(run(new Error("blocked"), true), "dark");
});

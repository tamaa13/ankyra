// Which theme a page comes up in, and that the script that decides it before the first paint agrees with the rule.
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { THEME_KEY, THEME_SCRIPT, isAppPath, resolveTheme } from "./theme";

test("a choice is kept everywhere; without one the app follows the system and the landing and docs are light", () => {
  for (const app of [true, false])
    for (const systemDark of [true, false]) {
      assert.equal(resolveTheme({ stored: "dark", app, systemDark }), "dark");
      assert.equal(resolveTheme({ stored: "light", app, systemDark }), "light");
    }
  assert.equal(resolveTheme({ stored: null, app: true, systemDark: true }), "dark");
  assert.equal(resolveTheme({ stored: null, app: true, systemDark: false }), "light");
  assert.equal(
    resolveTheme({ stored: null, app: false, systemDark: true }),
    "light",
    "the landing is light until chosen",
  );
  assert.equal(resolveTheme({ stored: "blue", app: true, systemDark: true }), "dark", "an unknown value is no choice");
});

test("the app's pages are Trade, Markets and Portfolio", () => {
  for (const p of ["/trade", "/trade/sol", "/trade/btc", "/markets", "/portfolio"]) assert.equal(isAppPath(p), true, p);
  for (const p of ["/", "/docs", "/docs/quickstart", "/trades", "/marketsx", "/predict"])
    assert.equal(isAppPath(p), false, p);
});

/** the head script, run for a page, a stored choice and a system setting; returns data-theme */
function head(path: string, stored: string | null, systemDark: boolean, broken = false): string | undefined {
  const dataset: Record<string, string> = {};
  vm.runInNewContext(THEME_SCRIPT, {
    document: { documentElement: { dataset } },
    location: { pathname: path },
    localStorage: {
      getItem: (k: string) => {
        if (broken) throw new Error("storage is not allowed");
        return k === THEME_KEY ? stored : null;
      },
    },
    matchMedia: () => ({ matches: systemDark }),
  });
  return dataset.theme;
}

test("before the first paint the same rule is applied", () => {
  for (const path of ["/", "/docs/quickstart", "/trade/sol", "/markets", "/portfolio"])
    for (const stored of [null, "light", "dark"])
      for (const systemDark of [true, false]) {
        const want = resolveTheme({ stored, app: isAppPath(path), systemDark });
        assert.equal(
          head(path, stored, systemDark),
          want === "dark" ? "dark" : undefined,
          `${path} ${stored} ${systemDark}`,
        );
      }
  // a browser that refuses storage: light, and nothing throws
  assert.equal(head("/trade/sol", null, true, true), undefined);
});

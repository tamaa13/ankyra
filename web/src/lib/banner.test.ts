// When the signed-out line at the top of the app is shown, and that the script that decides it before the first
// paint gives the same answer as the rule.
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { BANNER_KEY, BANNER_SCRIPT, SESSION_SIGNS, bannerOff } from "./banner";

test("the line is for a visitor who is not signed in and has not closed it", () => {
  assert.equal(bannerOff({ away: false, signs: false, status: "out" }), false);
  assert.equal(
    bannerOff({ away: false, signs: false, status: "loading" }),
    false,
    "a first visit: there from the first paint",
  );
  assert.equal(bannerOff({ away: false, signs: false, status: "in" }), true);
  assert.equal(bannerOff({ away: true, signs: false, status: "out" }), true, "closed in this tab");
  // signs of an earlier session: off while the session is finding out, back on if it turns out to be signed out
  assert.equal(bannerOff({ away: false, signs: true, status: "loading" }), true);
  assert.equal(bannerOff({ away: false, signs: true, status: "out" }), false);
});

/** the head script, run against a browser that holds the given keys */
function head(local: Record<string, string>, session: Record<string, string>, broken = false): string | undefined {
  const dataset: Record<string, string> = {};
  const store = (m: Record<string, string>) => ({
    getItem: (k: string) => {
      if (broken) throw new Error("storage is not allowed");
      return k in m ? m[k] : null;
    },
  });
  vm.runInNewContext(BANNER_SCRIPT, {
    document: { documentElement: { dataset } },
    localStorage: store(local),
    sessionStorage: store(session),
  });
  return dataset.banner;
}

test("before the first paint the same rule is applied, from what the browser holds", () => {
  assert.equal(head({}, {}), undefined, "a first visit: the line is drawn with the page");
  assert.equal(head({}, { [BANNER_KEY]: "1" }), "off");
  for (const k of SESSION_SIGNS) assert.equal(head({ [k]: "x" }, {}), "off", k);
  assert.equal(head({ "ankyra-theme": "dark" }, {}), undefined, "other keys say nothing about a session");
  // a browser that refuses storage: the line shows, and nothing throws
  assert.equal(head({}, {}, true), undefined);
});

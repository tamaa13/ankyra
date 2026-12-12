// What a shared link shows: a docs page keeps the site's image, and the image's words are the same everywhere.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { IMAGE_ALT, preview } from "./siteMeta";

test("the image's alt text is the same in the code and next to both image files", () => {
  for (const f of ["src/app/opengraph-image.alt.txt", "src/app/twitter-image.alt.txt"])
    assert.equal(readFileSync(f, "utf8").trim(), IMAGE_ALT);
});

test("a page's own preview names the site's image again (its own Open Graph fields replace the root's)", () => {
  const p = preview("10 October 2025, priced · Ankyra", "The evening …", "/docs/10-october-2025");
  const og = p.openGraph as { images: { url: string; width: number; height: number }[]; title: string };
  assert.deepEqual([og.images[0].url, og.images[0].width, og.images[0].height], ["/opengraph-image.png", 1200, 630]);
  assert.equal(og.title, "10 October 2025, priced · Ankyra");
  assert.equal((p.twitter as { card: string }).card, "summary_large_image");
});

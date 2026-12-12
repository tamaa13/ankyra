import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { allVectors } from "../src/vectors.ts";

test("committed cross-check vectors match the code (run `pnpm vectors` after changing the math)", () => {
  const committed = JSON.parse(readFileSync(new URL("../vectors/ankyra-math.json", import.meta.url), "utf8"));
  assert.deepEqual(committed, JSON.parse(JSON.stringify(allVectors())));
});

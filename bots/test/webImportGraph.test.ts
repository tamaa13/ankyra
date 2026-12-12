import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The web app compiles these bots files from source (web/tsconfig paths: @ankyra/shared,
 * @ankyra/bots/keeper/plan, @ankyra/bots/mm/quotes). Anything in their import graph must not import a
 * package by name: from web/ it can't be resolved (`import type { PublicKey } from
 * '@solana/web3.js'` in chain/engine.ts broke the web build, TS2307). Only relative imports and
 * @ankyra/shared (also mapped by the web) are allowed.
 */
const here = dirname(fileURLToPath(import.meta.url));
const bots = resolve(here, "..");
const ENTRIES = ["shared/src/index.ts", "src/keeper/plan.ts", "src/mm/quotes.ts"].map((p) => resolve(bots, p));
const ALLOWED = new Set(["@ankyra/shared"]);

test("the bots files the web compiles import no package by name (only relative paths and @ankyra/shared)", () => {
  const seen = new Set<string>();
  const bad: string[] = [];
  const stack = [...ENTRIES];
  while (stack.length) {
    const f = stack.pop()!;
    if (seen.has(f)) continue;
    seen.add(f);
    const src = readFileSync(f, "utf8");
    for (const m of src.matchAll(
      /(?:^|\n)\s*(?:import|export)\s[^'"]*?from\s+['"]([^'"]+)['"]|(?:^|\n)\s*import\s+['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g,
    )) {
      const spec = m[1] ?? m[2] ?? m[3]!;
      if (spec.startsWith(".")) {
        const target = resolve(dirname(f), spec);
        const file = existsSync(target)
          ? target
          : existsSync(`${target}.ts`)
            ? `${target}.ts`
            : resolve(target, "index.ts");
        if (existsSync(file)) stack.push(file);
        continue;
      }
      if (ALLOWED.has(spec)) {
        stack.push(resolve(bots, "shared/src/index.ts"));
        continue;
      }
      bad.push(`${f.slice(bots.length + 1)} imports '${spec}'`);
    }
  }
  assert.deepEqual(bad, [], `checked ${seen.size} files`);
});

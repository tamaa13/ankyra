// Writes the docs page "10 October 2025, priced" (content/docs/10-october-2025.md) from the evidence the landing
// quotes. Run it again whenever the engine's parameters or the keeper's / market maker's rules change; `pnpm test`
// fails until the page and the engine agree.
//   pnpm exec tsx scripts/oct10-page.ts
import { writeFileSync } from "node:fs";
import { oct10Page, PAGE_FILE } from "../src/lib/evidence/oct10Page";

writeFileSync(PAGE_FILE, oct10Page());
console.log("wrote", PAGE_FILE);

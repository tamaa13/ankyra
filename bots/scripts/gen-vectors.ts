/** Regenerate bots/shared/vectors/ankyra-math.json (cross-check vectors for the program). */
import { writeFileSync } from "node:fs";
import { allVectors } from "../shared/src/vectors.ts";

const out = new URL("../shared/vectors/ankyra-math.json", import.meta.url);
writeFileSync(out, JSON.stringify(allVectors(), null, 1) + "\n");
console.log(`wrote ${out.pathname}`);

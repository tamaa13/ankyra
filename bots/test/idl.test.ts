import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { PROGRAM_ID } from "../src/chain/layout.ts";

/** The bots' vendored IDL and IDL type must equal the program client's (program/client/src/idl). */
const here = dirname(fileURLToPath(import.meta.url));
const client = resolve(here, "..", "..", "program", "client", "src", "idl");
const vendored = resolve(here, "..", "src", "chain", "idl");

test("vendored IDL (program.json, program-types.ts) equals the client copy, and the program id matches", () => {
  const files = readdirSync(client);
  const json = files.filter((f) => f.endsWith(".json"));
  const ts = files.filter((f) => f.endsWith(".ts"));
  assert.equal(json.length, 1, `one IDL json in ${client}`);
  assert.equal(ts.length, 1, `one IDL type in ${client}`);
  assert.deepEqual(
    JSON.parse(readFileSync(join(vendored, "program.json"), "utf8")),
    JSON.parse(readFileSync(join(client, json[0]!), "utf8")),
    "re-copy the client IDL to src/chain/idl/program.json",
  );
  assert.equal(
    readFileSync(join(vendored, "program-types.ts"), "utf8"),
    readFileSync(join(client, ts[0]!), "utf8"),
    "re-copy the client IDL type to src/chain/idl/program-types.ts",
  );
  const idl = JSON.parse(readFileSync(join(vendored, "program.json"), "utf8")) as { address: string };
  if (!process.env.ANKYRA_PROGRAM_ID) assert.equal(PROGRAM_ID.toBase58(), idl.address);
});

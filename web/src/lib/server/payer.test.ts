// Where the relay's fee payer comes from: a file when a path is set, else the keypair itself in an environment
// variable (a host with no files). And that a failure never repeats any part of a key.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Keypair } from "@solana/web3.js";
import { feePayerFrom, keypairFromJson } from "./payer";

const json = (k: Keypair) => JSON.stringify(Array.from(k.secretKey));
const noFile = () => {
  throw new Error("ENOENT: no such file");
};

test("fee payer: from ANKYRA_FEE_PAYER_SECRET (a JSON array of the 64 bytes) when no path is set", () => {
  const k = Keypair.generate();
  const r = feePayerFrom({ ANKYRA_FEE_PAYER_SECRET: json(k) }, noFile);
  assert.equal(r.source, "env");
  assert.equal(r.problem, undefined);
  assert.equal(r.keypair?.publicKey.toBase58(), k.publicKey.toBase58());
  // as a host's settings page may store it: with spaces, a newline at the end, or quotes around the whole value
  assert.equal(
    feePayerFrom(
      { ANKYRA_FEE_PAYER_SECRET: "  [" + Array.from(k.secretKey).join(", ") + "]\n" },
      noFile,
    ).keypair?.publicKey.toBase58(),
    k.publicKey.toBase58(),
  );
  assert.equal(
    feePayerFrom({ ANKYRA_FEE_PAYER_SECRET: JSON.stringify(json(k)) }, noFile).keypair?.publicKey.toBase58(),
    k.publicKey.toBase58(),
  );
  // an empty path counts as not set
  assert.equal(feePayerFrom({ ANKYRA_FEE_PAYER_PATH: "  ", ANKYRA_FEE_PAYER_SECRET: json(k) }, noFile).source, "env");
});

test("fee payer: a path, when set, is the only place looked: the file's key is used, and a wrong path does not fall back to the variable", () => {
  const inFile = Keypair.generate();
  const inEnv = Keypair.generate();
  const seen: string[] = [];
  const read = (p: string) => {
    seen.push(p);
    return json(inFile);
  };
  const r = feePayerFrom(
    { ANKYRA_FEE_PAYER_PATH: "/somewhere/fee-payer.json", ANKYRA_FEE_PAYER_SECRET: json(inEnv) },
    read,
  );
  assert.deepEqual(seen, ["/somewhere/fee-payer.json"]);
  assert.equal(r.source, "file");
  assert.equal(r.keypair?.publicKey.toBase58(), inFile.publicKey.toBase58());
  // the file is not there: no keypair, and the other key is not quietly used instead
  const missing = feePayerFrom(
    { ANKYRA_FEE_PAYER_PATH: "/nowhere.json", ANKYRA_FEE_PAYER_SECRET: json(inEnv) },
    noFile,
  );
  assert.equal(missing.keypair, null);
  assert.equal(missing.source, "file");
  assert.match(missing.problem ?? "", /could not be read/);
  // the file is there and is not a keypair
  const junk = feePayerFrom({ ANKYRA_FEE_PAYER_PATH: "/junk.json" }, () => "{}");
  assert.equal(junk.keypair, null);
  assert.match(junk.problem ?? "", /not a keypair/);
});

test("fee payer: nothing configured is not a problem, just no relay", () => {
  assert.deepEqual(feePayerFrom({}, noFile), { keypair: null, source: "none" });
  assert.deepEqual(feePayerFrom({ ANKYRA_FEE_PAYER_SECRET: "   " }, noFile), { keypair: null, source: "none" });
});

test("fee payer: a value that is not a keypair gives no key and a reason that repeats none of it", () => {
  const k = Keypair.generate();
  const bytes = Array.from(k.secretKey);
  const bad: string[] = [
    "not json at all " + bytes.slice(0, 12).join(","), // not JSON
    JSON.stringify(bytes.slice(0, 32)), // the 32-byte seed only
    JSON.stringify([...bytes.slice(0, 63), 256]), // a number that is not a byte
    JSON.stringify([...bytes.slice(0, 63), 1.5]),
    JSON.stringify({ secretKey: bytes }), // not an array
    JSON.stringify(bytes.map(String)), // strings, not numbers
    JSON.stringify([...bytes.slice(0, 32), ...Array.from(Keypair.generate().secretKey).slice(32)]), // a seed with another key's public half
  ];
  for (const value of bad) {
    const r = feePayerFrom({ ANKYRA_FEE_PAYER_SECRET: value }, noFile);
    assert.equal(r.keypair, null);
    assert.equal(r.source, "env");
    assert.ok(r.problem && r.problem.startsWith("ANKYRA_FEE_PAYER_SECRET is not a keypair"));
    // no run of the value's own characters appears in what would be logged
    for (let i = 0; i + 8 <= value.length; i += 4)
      assert.ok(!r.problem.includes(value.slice(i, i + 8)), `the reason repeats part of the value: ${r.problem}`);
    assert.throws(
      () => keypairFromJson(value),
      (e: Error) => !e.message.includes(value.slice(0, 8)),
    );
  }
});

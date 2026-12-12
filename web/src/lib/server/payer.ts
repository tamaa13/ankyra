// Where the relay's fee-payer keypair comes from. Pure (the environment and the file reader are passed in), so it can
// be tested; lib/server/solana.ts calls it with the real ones. Nothing here logs, and no message it returns contains
// any part of a key.
//
//   ANKYRA_FEE_PAYER_PATH    a keypair file outside the repository (local development). Used whenever it is set.
//   ANKYRA_FEE_PAYER_SECRET  the same content as a string: a JSON array of the keypair's 64 bytes. For a host that
//                            has no files, such as Vercel. Used only when the path is not set, so a wrong path is a
//                            visible failure and never a quiet switch to another key.

import { Keypair } from "@solana/web3.js";

export type PayerEnv = { ANKYRA_FEE_PAYER_PATH?: string; ANKYRA_FEE_PAYER_SECRET?: string };
export type PayerResult = {
  keypair: Keypair | null;
  /** where it was looked for */
  source: "file" | "env" | "none";
  /** why there is no keypair although one was configured. Safe to log: it never quotes what was read. */
  problem?: string;
};

/** A keypair from the text of a Solana keypair file: a JSON array of 64 whole numbers from 0 to 255. Throws a plain reason otherwise. */
export function keypairFromJson(text: string): Keypair {
  let v: unknown;
  try {
    v = JSON.parse(text);
    // (a value pasted with its own quotes around it parses to a string: read that once more)
    if (typeof v === "string") v = JSON.parse(v);
  } catch {
    // (JSON.parse quotes its input in its message: that message is never passed on)
    throw new Error("it is not JSON");
  }
  if (!Array.isArray(v) || v.length !== 64 || !v.every((n) => Number.isInteger(n) && n >= 0 && n <= 255))
    throw new Error("it is not a JSON array of 64 bytes");
  try {
    return Keypair.fromSecretKey(Uint8Array.from(v as number[]));
  } catch {
    throw new Error("its 64 bytes are not a valid keypair");
  }
}

const reason = (e: unknown) => (e instanceof Error ? e.message : "it could not be read");

/** The relay's fee payer from the environment, or null (the relay then answers 503) with the reason when one was configured. */
export function feePayerFrom(env: PayerEnv, readFile: (path: string) => string): PayerResult {
  const path = env.ANKYRA_FEE_PAYER_PATH?.trim();
  if (path) {
    let text: string;
    try {
      text = readFile(path);
    } catch {
      return { keypair: null, source: "file", problem: "the file named by ANKYRA_FEE_PAYER_PATH could not be read" };
    }
    try {
      return { keypair: keypairFromJson(text), source: "file" };
    } catch (e) {
      return {
        keypair: null,
        source: "file",
        problem: `the file named by ANKYRA_FEE_PAYER_PATH is not a keypair: ${reason(e)}`,
      };
    }
  }
  const secret = env.ANKYRA_FEE_PAYER_SECRET?.trim();
  if (secret) {
    try {
      return { keypair: keypairFromJson(secret), source: "env" };
    } catch (e) {
      return { keypair: null, source: "env", problem: `ANKYRA_FEE_PAYER_SECRET is not a keypair: ${reason(e)}` };
    }
  }
  return { keypair: null, source: "none" };
}

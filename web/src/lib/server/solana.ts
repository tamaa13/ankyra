import "server-only";
// Server-side Solana access: the RPC endpoint (its URL may carry an API key, so it never reaches the browser) and the
// relay's fee-payer keypair (from a file outside the repo, or on a host without files from an environment variable:
// lib/server/payer.ts; never logged, never returned).

import { readFileSync } from "node:fs";
import { Connection, type Keypair } from "@solana/web3.js";
import { feePayerFrom } from "./payer";

export const rpcUrl = () => process.env.ANKYRA_RPC_URL || "https://api.devnet.solana.com";

// One line in the function log for every call the server makes to the RPC endpoint (the proxy, the relay, the oracle
// read, settle): which method, and what it costs on the provider's plan (a program-account scan 10 credits, any other
// call 1). Only the method and the credits: never the URL (it carries the key) or the parameters. A projection
// of the plan sums them from the logs (`vercel logs --json`, tag "rpc-call").
const CREDITS: Record<string, number> = { getProgramAccounts: 10 };
export function logRpc(methods: string[], via: string) {
  for (const m of methods) console.log(JSON.stringify({ tag: "rpc-call", method: m, credits: CREDITS[m] ?? 1, via }));
}
/** fetch for a web3.js Connection: logs each JSON-RPC method it sends, then sends it */
const countedFetch =
  (via: string): typeof fetch =>
  (input, init) => {
    try {
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
      const calls = Array.isArray(body) ? body : body ? [body] : [];
      logRpc(
        calls.map((c: { method?: string }) => String(c.method ?? "?")),
        via,
      );
    } catch {
      /* (a body that is not JSON: nothing to count) */
    }
    return fetch(input, init);
  };

let conn: Connection | null = null;
export const connection = () =>
  (conn ??= new Connection(rpcUrl(), { commitment: "confirmed", fetch: countedFetch("server") }));

let payer: Keypair | null | undefined;
/**
 * The relay's keypair: the file named by ANKYRA_FEE_PAYER_PATH, or when that is not set the keypair in
 * ANKYRA_FEE_PAYER_SECRET (a JSON array of its 64 bytes). null when neither is set or what is there is not a keypair
 * (the relay then answers 503). Looked up once per process. What is logged on a failure is the reason only.
 */
export function feePayer(): Keypair | null {
  if (payer !== undefined) return payer;
  const r = feePayerFrom(
    {
      ANKYRA_FEE_PAYER_PATH: process.env.ANKYRA_FEE_PAYER_PATH,
      ANKYRA_FEE_PAYER_SECRET: process.env.ANKYRA_FEE_PAYER_SECRET,
    },
    (path) => readFileSync(path, "utf8"),
  );
  if (r.problem) console.warn(`[relay] no fee payer: ${r.problem}`);
  payer = r.keypair;
  return payer;
}

/** a small fixed-window limiter per key (an IP, an owner). In memory: one server process, a devnet demo. */
const windows = new Map<string, { at: number; n: number }>();
export function allow(key: string, max: number, windowMs: number): boolean {
  const now = Date.now();
  const w = windows.get(key);
  if (!w || now - w.at > windowMs) {
    windows.set(key, { at: now, n: 1 });
    if (windows.size > 5000) for (const [k, v] of windows) if (now - v.at > windowMs) windows.delete(k);
    return true;
  }
  w.n += 1;
  return w.n <= max;
}

export const clientKey = (req: Request) => req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";

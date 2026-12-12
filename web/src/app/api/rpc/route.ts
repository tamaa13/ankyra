// The browser's only way to the Solana RPC: a proxy that forwards a short list of read methods to the server's
// endpoint (whose URL may hold an API key). Sending transactions is not on the list: those go through /api/relay.

import { NextResponse } from "next/server";
import { PROGRAM_ID } from "@/lib/chain/program";
import { allow, clientKey, logRpc, rpcUrl } from "@/lib/server/solana";
import { BRAND } from "@/lib/brand";

const READS = new Set([
  "getAccountInfo",
  "getMultipleAccounts",
  "getProgramAccounts",
  "getLatestBlockhash",
  "getSignatureStatuses",
  "getTransaction",
  "getSignaturesForAddress",
  "getBalance",
  "getTokenAccountBalance",
  "getSlot",
  "getBlockHeight",
  "getGenesisHash",
  "getVersion",
  "simulateTransaction",
]);

type Call = { jsonrpc?: string; id?: unknown; method?: unknown; params?: unknown };

function refuse(call: Call): string | null {
  if (typeof call.method !== "string" || !READS.has(call.method)) return `method ${String(call.method)} is not allowed`;
  // (program-account scans are allowed for this program only)
  if (call.method === "getProgramAccounts" && (!Array.isArray(call.params) || call.params[0] !== PROGRAM_ID.toBase58()))
    return `getProgramAccounts is limited to the ${BRAND} program`;
  return null;
}

// What the proxy remembers. Every open tab asks for the same things over and over: the venue's accounts (the two
// oracles and the two perp markets: the same call from every visitor), the scan of the program's Market accounts
// (the call RPC providers charge most for: ten credits a time on the plan this runs on), and the same handful of
// transactions for the account's history. The proxy keeps an answer for a time that suits the call and shares one
// request in flight between callers, so a room full of judges costs the endpoint about what one visitor does.
//   how long an answer is kept, by method (ms). Not listed: never kept (a blockhash, a signature's status, a simulation).
const KEEP: Record<string, number> = {
  getProgramAccounts: 60_000, // the list of markets: it changes when the keeper lists or closes one
  getMultipleAccounts: 2_400, // the venue read, the same from every visitor (just under a page's quickest beat, so one
  // page never gets its own last answer back, and any number of pages together cost one read per beat)
  getAccountInfo: 1_500,
  getTokenAccountBalance: 1_500,
  getBalance: 1_500,
  getSignaturesForAddress: 8_000,
  getTransaction: 600_000, // a confirmed transaction does not change
  getGenesisHash: 3_600_000,
  getVersion: 300_000,
};
/** what a call costs on the provider's plan (credits): a program-account scan ten, every other call one */
const COST: Record<string, number> = { getProgramAccounts: 10 };
type Answer = { status: number; json: { result?: unknown; error?: unknown } };
const kept = new Map<string, { at: number; ttl: number; answer: Promise<Answer> }>();
/** what was sent on to the endpoint and what was answered from memory, by method, since this instance started */
const tally = {
  since: Date.now(),
  upstream: {} as Record<string, number>,
  saved: {} as Record<string, number>,
  credits: 0,
};
const count = (m: Record<string, number>, k: string) => (m[k] = (m[k] ?? 0) + 1);

async function upstream(call: Call): Promise<Answer> {
  const method = String(call.method);
  count(tally.upstream, method);
  tally.credits += COST[method] ?? 1;
  logRpc([method], "proxy");
  const r = await fetch(rpcUrl(), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: call.params ?? [] }),
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  });
  const j = (await r.json()) as { result?: unknown; error?: unknown };
  return { status: r.status, json: j.error !== undefined ? { error: j.error } : { result: j.result } };
}

/** one call's answer: from memory when it is fresh enough, else from the endpoint (and then remembered). `fresh`: the
 *  caller has just changed something and must not be given what was read before it. */
function ask(call: Call, fresh: boolean): Promise<Answer> {
  const method = String(call.method);
  // (a read of many accounts at once is the books of every market, which every page asks for twice a minute: kept longer)
  const many =
    method === "getMultipleAccounts" &&
    Array.isArray(call.params) &&
    Array.isArray(call.params[0]) &&
    call.params[0].length > 16;
  const ttl = many ? 15_000 : (KEEP[method] ?? 0);
  if (!ttl) return upstream(call);
  const key = `${method}:${JSON.stringify(call.params ?? [])}`;
  const now = Date.now();
  const hit = kept.get(key);
  if (hit && !fresh && now - hit.at < hit.ttl) {
    count(tally.saved, method);
    return hit.answer;
  }
  const answer = upstream(call);
  kept.set(key, { at: now, ttl, answer });
  // (not kept: a failure, an error, and "not there yet": a transaction asked for before the endpoint has it)
  answer
    .then(
      (a) =>
        (a.status !== 200 || a.json.error !== undefined || a.json.result === null) &&
        kept.get(key)?.answer === answer &&
        kept.delete(key),
    )
    .catch(() => kept.get(key)?.answer === answer && kept.delete(key));
  if (kept.size > 800) for (const [k, v] of kept) if (now - v.at > v.ttl) kept.delete(k);
  return answer;
}

/** the tally, for measuring what a page costs (scripts/rpc-credits.py). Not in a production build. */
export async function GET() {
  if (process.env.NODE_ENV === "production" && process.env.ANKYRA_RPC_TALLY !== "1")
    return NextResponse.json({ error: "not here" }, { status: 404 });
  return NextResponse.json(tally, { headers: { "cache-control": "no-store" } });
}

export async function POST(req: Request) {
  if (!allow(`rpc:${clientKey(req)}`, 600, 60_000))
    return NextResponse.json(
      { jsonrpc: "2.0", error: { code: -32005, message: "too many requests" }, id: null },
      { status: 429 },
    );
  let body: Call | Call[];
  try {
    body = (await req.json()) as Call | Call[];
  } catch {
    return NextResponse.json(
      { jsonrpc: "2.0", error: { code: -32700, message: "parse error" }, id: null },
      { status: 400 },
    );
  }
  const calls = Array.isArray(body) ? body : [body];
  if (!calls.length || calls.length > 20)
    return NextResponse.json(
      { jsonrpc: "2.0", error: { code: -32600, message: "1 to 20 calls" }, id: null },
      { status: 400 },
    );
  for (const c of calls) {
    const why = refuse(c);
    if (why)
      return NextResponse.json(
        { jsonrpc: "2.0", error: { code: -32601, message: why }, id: c.id ?? null },
        { status: 403 },
      );
  }
  // (a caller that has just sent a transaction asks for what is true now, not what was read a second ago)
  const fresh = req.headers.get("x-ankyra-fresh") === "1";
  try {
    const answers = await Promise.all(calls.map((c) => ask(c, fresh)));
    const out = answers.map((a, i) => ({ jsonrpc: "2.0", id: calls[i].id ?? null, ...a.json }));
    const status = answers.find((a) => a.status !== 200)?.status ?? 200;
    return NextResponse.json(Array.isArray(body) ? out : out[0], { status, headers: { "cache-control": "no-store" } });
  } catch {
    return NextResponse.json(
      { jsonrpc: "2.0", error: { code: -32000, message: "the RPC endpoint did not answer" }, id: null },
      { status: 502 },
    );
  }
}

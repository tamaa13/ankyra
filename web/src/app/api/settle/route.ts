// Settling without the keeper. `settle_outcome` and `claim` are permissionless: anyone may send them once a market's
// time has passed. If the keeper is down, the app does it for the markets its users hold or look at, and the relay
// pays the fee. The server builds the transaction itself from what is on chain (the client only names a market and,
// to be paid out, its own margin account), so this route cannot be made to sign anything else.
//   POST { market, user? }
//     market past its time and still active  -> settle_outcome (+ claim for `user` if it holds a position there)
//     market settled, `user` still holds it  -> claim
//     otherwise                              -> nothing to do (200, done: false)
//     the market's account is gone (the keeper settled, paid and closed it) -> 200, done: false, why: "gone"; a page
//     that saw it expire before the keeper closed it asks in good faith, and it is not a failed request (a 404
//     would be a console error on every page looking at a 10-minute market the keeper has just closed)
// When the program refuses the transaction (most often: its oracle has no price at or after the market's time yet),
// that is not a failed request: the answer is 200 with done: false, why: "refused" and the program's reason, and it
// stands for half a minute. (An error status would have every open page retry it every few seconds, for every such market.)
// One attempt per market and user every 20 s, or every 4 s after a failed one (the answer of the last one is returned
// meanwhile), and a per-caller limit on attempts: an answer served from that memory costs nothing and is not counted
// (tabs asking about the same expired markets ran into the limit, 429s in the console).

import { NextResponse } from "next/server";
import { PublicKey, Transaction, type TransactionInstruction } from "@solana/web3.js";
import bs58 from "bs58";
import { PROGRAM_ID, SIDE, STATUS, configPda, num } from "@/lib/chain/program";
import { programFor } from "@/lib/chain/read";
import { relaySend } from "@/lib/server/relay";
import { allow, clientKey, connection, feePayer } from "@/lib/server/solana";

export const runtime = "nodejs";

type Answer = { status: number; body: Record<string, unknown> };
const recent = new Map<string, { at: number; answer: Promise<Answer> }>();

export async function POST(req: Request) {
  const kp = feePayer();
  if (!kp) return NextResponse.json({ error: "the relay is not configured" }, { status: 503 });
  let market: PublicKey;
  let user: PublicKey | null = null;
  try {
    const b = (await req.json()) as { market?: string; user?: string };
    market = new PublicKey(String(b.market));
    if (b.user) user = new PublicKey(String(b.user));
  } catch {
    return NextResponse.json({ error: "Name a market." }, { status: 400 });
  }
  const key = `${market.toBase58()}:${user?.toBase58() ?? ""}`;
  const now = Date.now();
  // the last answer stands for 20 s if it did something or found nothing to do, and for 4 s if it failed (the usual
  // failure is that the oracle has not yet published a price at or after the market's time: worth trying again soon)
  const hit = recent.get(key);
  if (hit) {
    const a = await hit.answer;
    // ("not yet" is only remembered for two seconds: the market's time may be about to pass)
    const keep =
      a.status !== 200
        ? 4_000
        : a.body.why === "not yet"
          ? 2_000
          : a.body.why === "refused"
            ? 30_000
            : a.body.why === "gone"
              ? 600_000
              : 20_000;
    if (now - hit.at < keep) return NextResponse.json(a.body, { status: a.status });
  }
  // (only an attempt counts against the caller's limit)
  if (!allow(`settle:${clientKey(req)}`, 30, 60_000))
    return NextResponse.json({ error: "Too many requests from here. Wait a minute." }, { status: 429 });
  const answer = attempt(market, user).catch((): Answer => ({
    status: 502,
    body: { error: "The network did not answer. It will be tried again." },
  }));
  recent.set(key, { at: now, answer });
  if (recent.size > 500) for (const [k, v] of recent) if (now - v.at > 60_000) recent.delete(k);
  const a = await answer;
  return NextResponse.json(a.body, { status: a.status });
}

async function attempt(market: PublicKey, user: PublicKey | null): Promise<Answer> {
  const kp = feePayer()!;
  const c = connection();
  const program = programFor(c);
  const info = await c.getAccountInfo(market);
  if (!info) return { status: 200, body: { done: false, why: "gone" } };
  if (!info.owner.equals(PROGRAM_ID)) return { status: 404, body: { error: "That is not a market of this program." } };
  let m;
  try {
    m = program.coder.accounts.decode("market", info.data);
  } catch {
    return { status: 404, body: { error: "That is not a market of this program." } };
  }
  if (num(m.side) === SIDE.perp) return { status: 400, body: { error: "A perp market does not settle." } };
  const expiry = num(m.expiryTs);
  const settled = num(m.status) === STATUS.settled;
  const nowSec = Math.floor(Date.now() / 1000);
  if (!settled && nowSec < expiry) return { status: 200, body: { done: false, why: "not yet" } };

  // does `user` (a margin account of this program) hold a position there?
  let holds = false;
  if (user) {
    const ui = await c.getAccountInfo(user);
    if (ui && ui.owner.equals(PROGRAM_ID)) {
      try {
        const u = program.coder.accounts.decode("userAccount", ui.data);
        holds = (u.legs as { market: PublicKey; qty: unknown }[]).some(
          (l) => l.market.equals(market) && num(l.qty) !== 0,
        );
      } catch {
        holds = false;
      }
    }
  }
  const ixs: TransactionInstruction[] = [];
  if (!settled) {
    const cfg = await program.account.config.fetch(configPda());
    const oracle = (cfg.assets as { oracle: PublicKey }[])[num(m.asset)].oracle;
    ixs.push(
      await program.methods.settleOutcome().accountsPartial({ config: configPda(), market, oracle }).instruction(),
    );
  }
  if (user && holds) ixs.push(await program.methods.claim().accountsPartial({ market, user }).instruction());
  if (!ixs.length)
    return { status: 200, body: { done: false, why: settled ? "settled, nothing to claim" : "nothing to do" } };

  const { blockhash } = await c.getLatestBlockhash("confirmed");
  const tx = new Transaction({ feePayer: kp.publicKey, recentBlockhash: blockhash });
  tx.add(...ixs);
  tx.sign(kp);
  const signature = bs58.encode(tx.signature!);
  const sent = await relaySend(tx.serialize(), signature, {
    status: async (sig) => (await c.getSignatureStatuses([sig])).value[0],
    send: (raw) => c.sendRawTransaction(raw, { skipPreflight: false, preflightCommitment: "confirmed", maxRetries: 2 }),
  });
  // (the program said no: nothing was done, and the caller is told why)
  if (sent.http === 400)
    return { status: 200, body: { done: false, why: "refused", reason: sent.body.error, program: sent.body.program } };
  return {
    status: sent.http,
    body: { ...sent.body, done: sent.http === 200, settled: !settled, claimed: !!(user && holds) },
  };
}

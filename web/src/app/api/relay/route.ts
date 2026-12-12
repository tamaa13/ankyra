// The fee-paying relay. A user with no SOL builds a transaction whose fee payer is the relay, signs it, and posts it
// here; the relay checks it (lib/server/relay.ts: only this program's user instructions, the relay's key only as
// payer), adds its signature and sends it. Posting the same bytes again is safe and expected (the client does it on a
// 429 or a timeout): it is the same transaction. GET returns the relay's public key, which the client builds with.

import { NextResponse } from "next/server";
import { Transaction } from "@solana/web3.js";
import bs58 from "bs58";
import { checkTransaction, relaySend } from "@/lib/server/relay";
import { allow, clientKey, connection, feePayer } from "@/lib/server/solana";

export const runtime = "nodejs";

export async function GET() {
  const kp = feePayer();
  if (!kp) return NextResponse.json({ error: "the relay is not configured" }, { status: 503 });
  return NextResponse.json(
    { feePayer: kp.publicKey.toBase58() },
    { headers: { "cache-control": "public, max-age=300" } },
  );
}

// signatures already let through, so a re-post of the same transaction is not charged against the caller's limits
const seen = new Map<string, number>();

export async function POST(req: Request) {
  const kp = feePayer();
  if (!kp) return NextResponse.json({ error: "the relay is not configured" }, { status: 503 });
  const ip = clientKey(req);
  // a coarse ceiling on every post, re-posts included
  if (!allow(`relay-any:${ip}`, 300, 60_000))
    return NextResponse.json(
      { error: "Too many requests from here. Wait a minute.", retryable: true },
      { status: 429 },
    );

  let tx: Transaction;
  try {
    const { tx: b64 } = (await req.json()) as { tx?: string };
    if (typeof b64 !== "string" || b64.length > 4000) throw new Error("bad body");
    tx = Transaction.from(Buffer.from(b64, "base64"));
  } catch {
    return NextResponse.json({ error: "Could not read that transaction." }, { status: 400 });
  }
  const checked = checkTransaction(tx, kp.publicKey);
  if (!checked.ok)
    return NextResponse.json({ error: `The relay does not sign this: ${checked.reason}.` }, { status: 403 });

  // The relay's signature over the same bytes is always the same, so this is also the transaction's identity.
  tx.partialSign(kp);
  const signature = bs58.encode(tx.signature!);
  const now = Date.now();
  if (!seen.has(signature)) {
    // a transaction not seen before counts against the caller: 40 a minute, and creating accounts (the relay's SOL goes
    // on rent) a few per caller and per owner an hour
    if (!allow(`relay:${ip}`, 40, 60_000))
      return NextResponse.json(
        { error: "Too many transactions from here. Wait a minute.", retryable: true },
        { status: 429 },
      );
    if (
      checked.rentPaying > 0 &&
      !(allow(`rent:${ip}`, 12, 3600_000) && allow(`rent:${checked.owner.toBase58()}`, 6, 3600_000))
    )
      return NextResponse.json(
        { error: "This wallet has used the faucet enough for now. Try again in an hour." },
        { status: 429 },
      );
    seen.set(signature, now);
    if (seen.size > 4000) for (const [k, at] of seen) if (now - at > 300_000) seen.delete(k);
  }

  const c = connection();
  const answer = await relaySend(tx.serialize(), signature, {
    status: async (sig) => (await c.getSignatureStatuses([sig])).value[0],
    // (no RPC-side retries: the client posts the same bytes again while it waits)
    send: (raw) => c.sendRawTransaction(raw, { skipPreflight: false, preflightCommitment: "confirmed", maxRetries: 0 }),
  });
  return NextResponse.json({ ...answer.body, instructions: checked.instructions }, { status: answer.http });
}

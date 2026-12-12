// The landing's live example (lib/landing/reference): a $1,000 SOL long at 10x priced both ways, by the ticket's
// engine, against the venue as the chain holds it (lib/server/liveVenue). Priced at most every five minutes and kept
// by the CDN as long, so the landing costs the RPC a few reads an hour, whatever its traffic. The answer carries the
// time it was priced: the page says so.

import { NextResponse } from "next/server";
import { referenceOf, type Reference } from "@/lib/landing/reference";
import { liveVenue } from "@/lib/server/liveVenue";
import { memo } from "@/lib/server/memo";

export const runtime = "nodejs";

const LIFE_S = 300;
const priced = memo(
  async (): Promise<Reference> => {
    const r = referenceOf(await liveVenue());
    if (!r) throw new Error("no quote from the books as they are");
    return r;
  },
  () => LIFE_S * 1000,
);

export async function GET() {
  const { last, error } = await priced();
  if (error) console.warn(`[reference] could not be priced: ${error instanceof Error ? error.message : String(error)}`);
  // (an older example is better than none for a while; with none at all the page simply leaves the figures out)
  if (!last || Date.now() - last.at > 4 * LIFE_S * 1000)
    return NextResponse.json(
      { error: "not priced right now" },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  const left = Math.max(30, LIFE_S - Math.round((Date.now() - last.at) / 1000));
  return NextResponse.json(last.value, {
    headers: { "Cache-Control": `public, s-maxage=${left}, stale-while-revalidate=${LIFE_S}` },
  });
}

"use client";
// The ticket's quote, kept current without holding up the page.
//
//   when the ticket changes   (a size, the leverage, the side, a strike) it is priced at once, on this thread: what is
//                             on screen always belongs to what is on the ticket, and the button never sends a quote
//                             priced for something else
//   when the venue changes    (every second, and at every read of the chain) the same ticket is priced again in a
//                             worker, and the answer replaces the figures when it comes, a few milliseconds later
// Pricing is about a thousand runs of the margin engine. Doing the once-a-second refresh on this thread cost a frame
// of 70 ms and more every second on a slow device (lib/engine/quoteJob.ts has the measurement); the chart's
// crosshair and the page's scrolling stopped with it.
// Where there is no worker, or it fails, the refresh is priced on this thread as it was before.

import { useEffect, useMemo, useRef, useState } from "react";
import type { AccountState, Venue } from "@/lib/client/types";
import { quote, type Quote, type TicketInput } from "@/lib/engine/quote";
import { accountForJob, inputKey, snapshotVenue, type QuoteAnswer, type QuoteJob } from "@/lib/engine/quoteJob";

type Line = { post(job: QuoteJob): void; listen(f: (a: QuoteAnswer) => void): () => void };
/** undefined: not tried yet · null: no worker here (or it failed) */
let line: Line | null | undefined;
const DEAD: QuoteAnswer = { seq: -1, key: "", q: null, failed: "worker" };
/** how the last refresh was priced, for the smoothness script and for anyone looking (window.__ankyraQuote) */
const stats = { worker: 0, here: 0 };

function open(): Line | null {
  if (line !== undefined) return line;
  if (typeof window === "undefined" || typeof Worker === "undefined") return (line = null);
  (window as unknown as { __ankyraQuote?: typeof stats }).__ankyraQuote = stats;
  try {
    const w = new Worker(new URL("../../lib/engine/quote.worker.ts", import.meta.url), { type: "module" });
    const heard = new Set<(a: QuoteAnswer) => void>();
    let busy = false;
    // (only the newest job waits: an answer for a venue two seconds old is of no use)
    let next: QuoteJob | null = null;
    const fail = () => {
      line = null;
      w.terminate();
      heard.forEach((f) => f(DEAD));
    };
    const send = (job: QuoteJob) => {
      try {
        busy = true;
        w.postMessage(job);
      } catch {
        fail();
      }
    };
    w.onmessage = (e: MessageEvent<QuoteAnswer>) => {
      busy = false;
      if (e.data.failed) return fail();
      stats.worker += 1;
      heard.forEach((f) => f(e.data));
      if (next) {
        const job = next;
        next = null;
        send(job);
      }
    };
    w.onerror = fail;
    w.onmessageerror = fail;
    line = {
      post(job) {
        if (busy) next = job;
        else send(job);
      },
      listen(f) {
        heard.add(f);
        return () => void heard.delete(f);
      },
    };
  } catch {
    line = null;
  }
  return line;
}

export function useQuote(input: TicketInput, account: AccountState, venue: Venue): Quote | null {
  const key = inputKey(input);
  const priced = venue.price[input.asset] != null;
  const seq = useRef(0);
  // The ticket as it is now, priced here: once per change of the ticket, and once when the first price arrives.
  // (It reads the account and the venue of the render it runs in; their later changes are the refresh's business.)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const base = useMemo(() => ({ q: quote(input, account, venue), after: seq.current }), [key, priced]);
  const [fresh, setFresh] = useState<QuoteAnswer | null>(null);
  const [dead, setDead] = useState(false);

  useEffect(() => {
    const l = open();
    if (!l) return;
    return l.listen((a) => {
      if (a.failed) setDead(true);
      else setFresh((cur) => (cur && cur.seq > a.seq ? cur : a));
    });
  }, []);

  // the refresh: the same ticket against the venue and the account as they now are
  useEffect(() => {
    const l = open();
    seq.current += 1;
    if (l)
      l.post({
        seq: seq.current,
        key,
        input,
        account: accountForJob(account),
        venue: snapshotVenue(venue, input.asset, account),
      });
    else {
      stats.here += 1;
      setFresh({ seq: seq.current, key, q: quote(input, account, venue) });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, account, venue, dead]);

  // the refresh's answer stands once it is for this ticket and newer than the pricing done here
  return fresh && fresh.key === key && fresh.seq > base.after ? fresh.q : base.q;
}

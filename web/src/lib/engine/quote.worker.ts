// The ticket's quote, priced off the page's thread. One job in, one answer out; the page sends only its newest job
// (components/trade/useQuote.ts). Why this exists, and what crosses the line: ./quoteJob.ts.

import { quote } from "./quote";
import { venueOf, type QuoteAnswer, type QuoteJob } from "./quoteJob";

const scope = self as unknown as {
  onmessage: ((e: MessageEvent<QuoteJob>) => void) | null;
  postMessage(answer: QuoteAnswer): void;
};

scope.onmessage = (e) => {
  const { seq, key, input, account, venue } = e.data;
  try {
    scope.postMessage({ seq, key, q: quote(input, account, venueOf(venue)) });
  } catch (err) {
    // (the page then prices on its own thread, as it did before there was a worker)
    scope.postMessage({ seq, key, q: null, failed: err instanceof Error ? err.message : String(err) });
  }
};

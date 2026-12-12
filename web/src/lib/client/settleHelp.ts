// When this browser may ask the server again to settle a market (POST /api/settle: the fallback for when the keeper
// is behind). It asked far too often: a market the program refuses to settle (its oracle has no price past the
// market's time yet, typically) was asked again every eight seconds, and with several such markets on the list that
// was dozens of refused requests a minute, as seen in a browser's console on Markets.
//   done, nothing   it is settled, or there was nothing to do: look again in 30 s
//   not-yet         the market's time has not quite passed: 8 s
//   refused         the program would not settle or pay it now. A market this account holds is worth asking again,
//                   more and more slowly (1, 2, 4 … 10 minutes); one it does not hold is left to the keeper for good
//   failed          the request itself failed (the network, the limit): 15 s, 30 s … 5 minutes for a held market;
//                   one it does not hold is dropped after the second failure

//   gone            the market's account is closed (settled, paid, closed by the keeper): never again
export type SettleAnswer = "done" | "nothing" | "not-yet" | "refused" | "failed" | "gone";
export type SettleHelp = { until: number; fails: number; gaveUp?: boolean };

const MIN = 60_000;

/** `prev`: what was known before this answer. `held`: the account holds a position in the market. Times in ms. */
export function nextAsk(prev: SettleHelp | undefined, answer: SettleAnswer, held: boolean, now: number): SettleHelp {
  const fails = prev?.fails ?? 0;
  if (answer === "gone") return { until: Infinity, fails, gaveUp: true };
  if (answer === "done" || answer === "nothing") return { until: now + 30_000, fails: 0 };
  if (answer === "not-yet") return { until: now + 8_000, fails };
  if (answer === "refused")
    return held
      ? { until: now + Math.min(10 * MIN, MIN * 2 ** fails), fails: fails + 1 }
      : { until: Infinity, fails: fails + 1, gaveUp: true };
  // failed
  if (!held && fails >= 1) return { until: Infinity, fails: fails + 1, gaveUp: true };
  return { until: now + Math.min(5 * MIN, 15_000 * 2 ** fails), fails: fails + 1 };
}

/** may it be asked now? */
export const mayAsk = (h: SettleHelp | undefined, now: number) => !h || (!h.gaveUp && now >= h.until);

/** what the server's answer was: its status and, when it answered properly, its body */
export function readAnswer(ok: boolean, body: { done?: unknown; why?: unknown } | null): SettleAnswer {
  if (!ok || !body) return "failed";
  if (body.done) return "done";
  return body.why === "not yet"
    ? "not-yet"
    : body.why === "refused"
      ? "refused"
      : body.why === "gone"
        ? "gone"
        : "nothing";
}

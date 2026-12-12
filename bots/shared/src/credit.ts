/**
 * Margin credit for outcome positions, DESIGN.md §12:
 *   credit per contract = min(best bid, model value) × (1 − haircut), with a credit cap.
 *
 * The merged YES/NO book means a NO bid at p is a YES ask at 1 − p, so:
 *   best NO bid = 1 − best YES ask.
 * With no bid on the side being credited the credit is 0 (nobody would buy it).
 *
 * This is the reference the web app uses for previews. The program is the source of
 * truth; keep this in step with its implementation (see bots/README.md).
 */

export interface BookTop {
  /** Best YES bid in [0,1], or null if the YES bid side is empty. */
  bestYesBid: number | null;
  /** Best YES ask in [0,1], or null if the YES ask side is empty. */
  bestYesAsk: number | null;
}

export function bestNoBid(top: BookTop): number | null {
  return top.bestYesAsk === null ? null : 1 - top.bestYesAsk;
}

export interface CreditInput {
  /** Contracts held on the YES side (≥ 0). */
  yes: number;
  /** Contracts held on the NO side (≥ 0). */
  no: number;
  /** Model value of YES in [0,1] (see yesFairValue). */
  modelYes: number;
  top: BookTop;
  /** Haircut h in [0,1). */
  haircut: number;
  /** Optional cap on total credit from this market, USD. */
  capUsd?: number;
}

/** USD credit this outcome position contributes toward margin. */
export function outcomeCredit(input: CreditInput): number {
  const { yes, no, modelYes, top, haircut } = input;
  if (yes < 0 || no < 0) throw new RangeError("position sizes must be non-negative");
  if (!(haircut >= 0 && haircut < 1)) throw new RangeError(`haircut must be in [0,1), got ${haircut}`);
  const yesBid = top.bestYesBid;
  const noBid = bestNoBid(top);
  const yesUnit = yesBid === null ? 0 : Math.min(yesBid, modelYes);
  const noUnit = noBid === null ? 0 : Math.min(noBid, 1 - modelYes);
  const raw = (yes * yesUnit + no * noUnit) * (1 - haircut);
  return input.capUsd === undefined ? raw : Math.min(raw, input.capUsd);
}

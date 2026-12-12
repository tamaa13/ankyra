/**
 * Roll close prices (program v0.3 M2: a roll may only close the expiring leg at >= 90% of its
 * model value, in held-side terms). Shared by the keeper (its close limit) and the MM (the bid it
 * rests for legs being rolled), so the two always meet:
 *   keeper close limit   KEEPER_CLOSE_FACTOR (92%) of model: 2% above the program floor
 *   MM roll-close quote  MM_ROLL_FACTOR (94%) of model: at or through the keeper's limit
 */
import type { FairValueInput } from "@ankyra/shared";
import { yesFairValue } from "@ankyra/shared";

export const KEEPER_CLOSE_FACTOR = 0.92;
export const MM_ROLL_FACTOR = 0.94;

/**
 * Close price in ticks (1..99) for a leg holding YES (`yesHeld`) or NO, at `factor` of its model
 * value: YES sells at >= factor·v_yes; NO buys YES back at <= 1 − factor·v_no.
 */
export function rollCloseTicks(yesHeld: boolean, fv: FairValueInput, factor = KEEPER_CLOSE_FACTOR): number {
  const vYes = yesFairValue(fv);
  const t = yesHeld ? Math.ceil(factor * vYes * 100 - 1e-9) : Math.floor((1 - factor * (1 - vYes)) * 100 + 1e-9);
  return Math.max(1, Math.min(99, t));
}

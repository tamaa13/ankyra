// The swings of a price series: where it turned by at least `threshold` from its last extreme, ignoring turns that
// last under `minBars`. One colour per swing (green up, red down) on the landing's loader line.

export type Swing = { from: number; to: number; up: boolean };

export function swings(prices: readonly number[], threshold = 0.025, minBars = 5): Swing[] {
  const piv = [0];
  let direction = 0;
  let hi = 0;
  let lo = 0;
  for (let i = 1; i < prices.length; i += 1) {
    const p = prices[i];
    if (p > prices[hi]) hi = i;
    if (p < prices[lo]) lo = i;
    if (direction >= 0 && p <= prices[hi] * (1 - threshold)) {
      if (hi !== piv[piv.length - 1]) piv.push(hi);
      direction = -1;
      hi = lo = i;
    } else if (direction <= 0 && p >= prices[lo] * (1 + threshold)) {
      if (lo !== piv[piv.length - 1]) piv.push(lo);
      direction = 1;
      hi = lo = i;
    }
  }
  if (piv[piv.length - 1] !== prices.length - 1) piv.push(prices.length - 1);
  // a turn shorter than minBars is noise inside the larger move: drop it (both its pivots), shortest first
  for (;;) {
    let k = -1;
    for (let i = 1; i < piv.length - 2; i += 1)
      if (piv[i + 1] - piv[i] < minBars && (k < 0 || piv[i + 1] - piv[i] < piv[k + 1] - piv[k])) k = i;
    if (k < 0) break;
    piv.splice(k, 2);
  }
  const out: Swing[] = [];
  for (let i = 0; i + 1 < piv.length; i += 1)
    out.push({ from: piv[i], to: piv[i + 1], up: prices[piv[i + 1]] >= prices[piv[i]] });
  return out;
}

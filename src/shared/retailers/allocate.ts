// Sharing a card charge out across the items it paid for.
//
// A retailer charge is items + tax + shipping − promotions (and, with a gift
// card, only part of that). Each item carries its share of the whole charge in
// proportion to its own price, so a split's portions add up to the card charge
// to the cent and each category bears its own tax. Pure.

/**
 * Each item's share of `charge`, in the same order as `prices` (line totals:
 * unit price × quantity). Shares are proportional to price and rounded with
 * the **largest remainder** method, so they always sum to `charge` exactly.
 * Negative or zero prices carry nothing; if no item has a positive price the
 * charge is shared equally. Works for a negative charge (a refund) too.
 */
export function allocateCharge(prices: number[], charge: number): number[] {
  if (prices.length === 0) return [];
  const totalCents = Math.round(charge * 100);
  const weights = prices.map((p) => (p > 0 ? p : 0));
  const weightSum = weights.reduce((s, w) => s + w, 0);
  const shares = weightSum > 0 ? weights.map((w) => w / weightSum) : prices.map(() => 1 / prices.length);

  const sign = totalCents < 0 ? -1 : 1;
  const magnitude = Math.abs(totalCents);
  const exact = shares.map((s) => s * magnitude);
  const floored = exact.map((e) => Math.floor(e + 1e-9));
  let left = magnitude - floored.reduce((s, c) => s + c, 0);
  // Hand the leftover cents to the largest fractional parts (ties: earlier item).
  const order = exact
    .map((e, i) => ({ i, frac: e - floored[i] }))
    .sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (const { i } of order) {
    if (left <= 0) break;
    floored[i] += 1;
    left -= 1;
  }
  return floored.map((c) => (sign * c) / 100);
}

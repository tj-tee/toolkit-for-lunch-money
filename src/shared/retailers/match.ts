// Matching a retailer's card charges to the transactions the bank reported.
//
// The order page says "Visa ending 1234 · Oct 12 · $34.56"; the bank says
// "AMAZON MKTPL*AB12C · Oct 14 · −$34.56". Same account is unknowable from the
// retailer side, so the match is: the payee looks like the retailer, the
// amount is exactly the charge (a refund is an inflow), and the bank posted it
// on the charge date or up to a few days after. One transaction per charge,
// closest date first. Pure.

import type { Transaction } from "../model";

/** Banks post a card charge on its date or a few days later (a day early covers time zones). */
export const CHARGE_POST_WINDOW = { before: 1, after: 5 } as const;

export interface RetailCharge {
  /** Stable id for this charge (order id + index). */
  key: string;
  /** `YYYY-MM-DD` the retailer charged the card. */
  date: string;
  /** Positive = money out (a purchase); negative = a refund. */
  amount: number;
}

export interface ChargeMatch<C extends RetailCharge> {
  charge: C;
  transaction: Transaction;
}

export interface ChargeMatchResult<C extends RetailCharge> {
  matched: ChargeMatch<C>[];
  /** Charges with no transaction yet (not imported, still pending, another account). */
  unmatchedCharges: C[];
  /** Retailer-looking transactions in the window with no charge (other orders / accounts). */
  unmatchedTransactions: Transaction[];
}

const DAY_MS = 86_400_000;
const dayNumber = (date: string) => {
  const [y, m, d] = date.split("-").map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / DAY_MS);
};
const cents = (n: number) => Math.round(n * 100);

/**
 * Pair each charge with one transaction: `looksLike(t, charge)` (the payee or
 * raw bank description looks like that charge's merchant), `t.amount === −charge.amount` to the cent, and
 * `t.date` within [charge − before, charge + after] days. Pairs are taken
 * globally closest-date first (then charge order, then transaction id), so an
 * early charge can't steal a transaction that sits closer to a later one.
 */
export function matchCharges<C extends RetailCharge>(
  charges: C[],
  transactions: Transaction[],
  looksLike: (t: Transaction, charge: C) => boolean,
  window: { before: number; after: number } = CHARGE_POST_WINDOW
): ChargeMatchResult<C> {
  const candidates = transactions.filter((t) => charges.some((c) => looksLike(t, c)));
  const pairs: { distance: number; ci: number; t: Transaction }[] = [];
  charges.forEach((c, ci) => {
    const want = -cents(c.amount);
    const day = dayNumber(c.date);
    for (const t of candidates) {
      if (cents(t.amount) !== want || !looksLike(t, c)) continue;
      const offset = dayNumber(t.date) - day;
      if (offset < -window.before || offset > window.after) continue;
      pairs.push({ distance: Math.abs(offset), ci, t });
    }
  });
  pairs.sort((a, b) => a.distance - b.distance || a.ci - b.ci || a.t.id.localeCompare(b.t.id));

  const usedCharges = new Set<number>();
  const usedTxns = new Set<string>();
  const matched: ChargeMatch<C>[] = [];
  for (const p of pairs) {
    if (usedCharges.has(p.ci) || usedTxns.has(p.t.id)) continue;
    usedCharges.add(p.ci);
    usedTxns.add(p.t.id);
    matched.push({ charge: charges[p.ci], transaction: p.t });
  }
  matched.sort((a, b) => b.transaction.date.localeCompare(a.transaction.date) || a.charge.key.localeCompare(b.charge.key));

  // Leftover retailer transactions only within the span the charges cover —
  // older ones simply weren't fetched.
  const days = charges.map((c) => dayNumber(c.date));
  const from = days.length ? Math.min(...days) - window.before : Infinity;
  const to = days.length ? Math.max(...days) + window.after : -Infinity;
  return {
    matched,
    unmatchedCharges: charges.filter((_, i) => !usedCharges.has(i)),
    unmatchedTransactions: candidates.filter((t) => {
      const d = dayNumber(t.date);
      return !usedTxns.has(t.id) && d >= from && d <= to;
    }),
  };
}

/**
 * Amazon's family as the bank shows it, for picking what to itemize before a
 * fetch: Amazon itself plus the subsidiaries that charge under their own names
 * (Audible, Blink, Kindle). After a fetch, matching uses each charge's own
 * descriptor instead.
 */
export function mightBeAmazon(t: Pick<Transaction, "payee" | "importDescription">): boolean {
  return looksLikeAmazon(t) || /\b(audible|blink|kindle)\b/i.test(`${t.payee} ${t.importDescription ?? ""}`);
}

/** Amazon's names on a bank statement: "AMAZON MKTPL*…", "Amazon.com*…", "AMZN Mktp US*…". */
export function looksLikeAmazon(t: Pick<Transaction, "payee" | "importDescription">): boolean {
  return /\bamazon\b|\bamzn\b/i.test(`${t.payee} ${t.importDescription ?? ""}`);
}

// The arithmetic behind the split-dialog helpers, in integer cents. Pure: the
// DOM part (index.tsx) reads the dialog, asks these what to fill, and writes it.
//
// Amounts keep the transaction's own sign: if the transaction is negative (a
// refund in Lunch Money's dialog), the splits are negative too. A fill that
// would flip a split's sign against the transaction is refused, because it
// means the other splits already add up to more than the transaction.

/** Separators a locale uses, e.g. en-US → { group: ",", decimal: "." }. */
function separators(locale?: string): { group: string; decimal: string } {
  const parts = new Intl.NumberFormat(locale).formatToParts(1234567.8);
  return {
    group: parts.find((p) => p.type === "group")?.value ?? ",",
    decimal: parts.find((p) => p.type === "decimal")?.value ?? ".",
  };
}

/**
 * Text to cents: "$1,234.56", "-$12.00", "1.234,56 €", "(12.00)", "12.5", "".
 * Returns null when there's no number (an empty input). A separator followed
 * by 1–2 final digits is the decimal point whatever the locale; a separator
 * followed by exactly 3 is settled by the locale ("1.234" is 1234 in de-DE).
 */
export function parseAmount(text: string | null | undefined, locale?: string): number | null {
  if (text == null) return null;
  let s = text.trim();
  if (!/\d/.test(s)) return null;
  const negative = /^\(.*\)$/.test(s) || /^[^\d]*[-−]/.test(s) || /[-−]$/.test(s);
  s = s.replace(/[^\d.,]/g, "");

  const last = Math.max(s.lastIndexOf("."), s.lastIndexOf(","));
  let whole = s;
  let frac = "";
  if (last >= 0) {
    const after = s.slice(last + 1);
    const sep = s[last];
    const isDecimal = after.length === 1 || after.length === 2 || (after.length !== 3 ? after.length > 0 : sep === separators(locale).decimal);
    if (isDecimal) {
      whole = s.slice(0, last);
      frac = after;
    }
  }
  whole = whole.replace(/[.,]/g, "");
  const cents = Number(whole || "0") * 100 + Math.round(Number(`0.${frac || "0"}`) * 100);
  if (!Number.isFinite(cents)) return null;
  return negative ? -cents : cents;
}

/** Cents as the plain number an amount input takes: 123456 → "1234.56", -50 → "-0.50". */
export function formatForInput(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(Math.round(cents));
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

const sum = (xs: (number | null)[]) => xs.reduce<number>((t, x) => t + (x ?? 0), 0);
const sameSign = (a: number, total: number) => a !== 0 && Math.sign(a) === Math.sign(total);

/**
 * Signed split amounts, the way Lunch Money counts them: each split's box
 * holds a magnitude and its sign toggle says + or − (what's on screen). A
 * split without a toggle takes the original's sign.
 *
 * Captured case: original −99.25, boxes 40 / 59.25 / 10 with split 2 toggled
 * +, Lunch Money says −108.50 left: −99.25 − (−40 + 59.25 − 10). ✓
 *
 * Lunch Money's own "left to split" is deliberately NOT an input here: it lags
 * whatever hasn't been committed yet. It's only compared afterwards
 * (`agreesWithLm`) to report a mismatch.
 */
export function signedSplits(originalCents: number, magnitudes: (number | null)[], toggleSigns: (1 | -1 | null)[]): (number | null)[] {
  const parentSign = originalCents < 0 ? -1 : 1;
  return magnitudes.map((m, i) => (m === null ? null : m * (toggleSigns[i] ?? parentSign)));
}

/** Whether Lunch Money's "left to split" matches these signed splits. */
export function agreesWithLm(originalCents: number, splits: (number | null)[], lmLeftCents: number | null): boolean {
  return lmLeftCents !== null && remainingCents(originalCents, splits) === lmLeftCents;
}

/** What's left to assign: the transaction total minus every split filled in so far. */
export function remainingCents(totalCents: number, splits: (number | null)[]): number {
  return totalCents - sum(splits);
}

/**
 * Auto-fill: when exactly one split is still empty (null), it gets the rest of
 * the total. Returns which split and how much, or null when there's nothing
 * sensible to fill (no empty split, several empty, nothing left, or the
 * others already exceed the total).
 */
export function autoFill(totalCents: number, splits: (number | null)[]): { index: number; cents: number } | null {
  const empty = splits.flatMap((v, i) => (v === null ? [i] : []));
  if (empty.length !== 1) return null;
  const cents = remainingCents(totalCents, splits);
  return sameSign(cents, totalCents) ? { index: empty[0], cents } : null;
}

/**
 * The ⚖ button on split `index`: that split absorbs whatever is left (added
 * to its own amount, of either sign, or to 0 when empty). Returns its new
 * amount, or null when nothing is left or the result would cross zero.
 */
export function assignRemainder(totalCents: number, splits: (number | null)[], index: number): number | null {
  const left = remainingCents(totalCents, splits);
  if (left === 0) return null;
  const next = (splits[index] ?? 0) + left;
  return sameSign(next, totalCents) ? next : null;
}

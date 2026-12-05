/* eslint-disable */
// Split-dialog arithmetic: parsing amounts, the auto-fill of the last empty
// split, and the ⚖ "put the remainder here" button. All in cents.
import { assignRemainder, autoFill, formatForInput, parseAmount, remainingCents, signedSplits, agreesWithLm } from "../src/content/features/assignRemainingBalance/split-math";

let failures = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) {
    failures++;
    console.log(`FAIL ${name}\n  actual   ${JSON.stringify(actual)}\n  expected ${JSON.stringify(expected)}`);
  } else console.log(`ok   ${name}`);
}

// --- parsing ---------------------------------------------------------------------------------
check("US currency text", ["$1,234.56", "-$12.00", "$0.30", "12.5", "7"].map((t) => parseAmount(t, "en-US")), [123456, -1200, 30, 1250, 700]);
check("accounting negatives and unicode minus", [parseAmount("(12.00)", "en-US"), parseAmount("−4.20", "en-US"), parseAmount("4.20-", "en-US")], [-1200, -420, -420]);
check("comma-decimal locales", [parseAmount("1.234,56 €", "de-DE"), parseAmount("12,5", "de-DE"), parseAmount("-3,00 €", "de-DE")], [123456, 1250, -300]);
check("a typed dot decimal still works in a comma locale", parseAmount("12.50", "de-DE"), 1250);
check("three digits after a separator follow the locale", [parseAmount("1,234", "en-US"), parseAmount("1.234", "de-DE"), parseAmount("1.234", "en-US")], [123400, 123400, 123]);
check("no number → null (an empty input)", [parseAmount("", "en-US"), parseAmount("  ", "en-US"), parseAmount(null, "en-US"), parseAmount("$", "en-US")], [null, null, null, null]);

check("formatting for an input", [formatForInput(123456), formatForInput(-50), formatForInput(0), formatForInput(7)], ["1234.56", "-0.50", "0.00", "0.07"]);

// --- remaining ------------------------------------------------------------------------------
check("remaining ignores empty splits", remainingCents(10000, [2500, null]), 7500);
check("float-proof: 0.10 + 0.20 of 0.30 leaves exactly 0", remainingCents(30, [10, 20]), 0);

// --- auto-fill ------------------------------------------------------------------------------
check("the one empty split gets the rest", autoFill(10000, [2500, null]), { index: 1, cents: 7500 });
check("works with the empty split first", autoFill(10000, [null, 2500, 1000]), { index: 0, cents: 6500 });
check("two empty splits: no guess", autoFill(10000, [2500, null, null]), null);
check("nothing empty: nothing to do", autoFill(10000, [2500, 7500]), null);
check("others already cover it: nothing", autoFill(10000, [10000, null]), null);
check("others exceed the total: refuse", autoFill(10000, [12000, null]), null);
check("a refund (negative total) fills negative", autoFill(-656, [-200, null]), { index: 1, cents: -456 });

// --- the ⚖ button ---------------------------------------------------------------------------
check("rebalances: total 100, splits 50 and 30, ⚖ on the 30 → 50", assignRemainder(10000, [5000, 3000], 1), 5000);
check("rebalances down too: 50 and 70, ⚖ on the 70 → 50", assignRemainder(10000, [5000, 7000], 1), 5000);
check("three splits: ⚖ makes this one total − the other two", assignRemainder(10000, [2000, 3000, 1000], 2), 5000);
check("adds the remainder to a positive split", assignRemainder(10000, [2500, 1000], 1), 7500);
check("fills an empty split", assignRemainder(10000, [2500, null], 1), 7500);
check("takes back an over-assignment", assignRemainder(10000, [8000, 4000], 1), 2000);
check("refuses to cross zero", assignRemainder(10000, [12000, 1000], 1), null);
check("nothing left: no change", assignRemainder(10000, [2500, 7500], 0), null);
check("refunds work the same way", assignRemainder(-656, [-200, -100], 1), -456);
check("a zero split with nothing left stays as it is", assignRemainder(10000, [10000, 0], 1), null);

// --- sign toggles (TJ's 3-split capture) ------------------------------------------------------
// Original −99.25; boxes 40 / 59.25 / 10; split 2's toggle is "+"; Lunch Money shows −108.50 left.
const captured = signedSplits(-9925, [4000, 5925, 1000], [-1, 1, -1]);
check("each box takes its toggle's sign", captured, [-4000, 5925, -1000]);
check("…which reproduces Lunch Money's −108.50", agreesWithLm(-9925, captured, -10850), true);
check("⚖ on the +59.25 split: it becomes −49.25 (flip its toggle, box 49.25)", assignRemainder(-9925, captured, 1), -4925);
check("⚖ on the 10: −118.50 balances it against the +59.25", assignRemainder(-9925, captured, 2), -11850);
check("a stale Lunch Money figure is reported, not used", agreesWithLm(-9925, captured, -2000), false);
check("no toggle: the parent's sign", signedSplits(-9925, [4000, null], [null, null]), [-4000, null]);
check("an income transaction: positive splits", signedSplits(5000, [3000, null], [1, 1]), [3000, null]);

console.log(failures ? `split-math: ${failures} FAILED` : "split-math: all checks passed");
process.exit(failures ? 1 : 0);

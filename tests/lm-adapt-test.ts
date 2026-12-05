/* eslint-disable */
// Lunch Money ↔ retailer modules: the sign flip, which rows can be itemized,
// category options, and turning an itemize plan into Lunch Money calls.
import { categoryOptions, lmAmount, notItemizableReason, planLmWrite, toTransaction } from "../src/shared/lunchmoney/adapt";
import { planItemize, type ItemizedLine } from "../src/shared/retailers/itemize";
import { allocateCharge } from "../src/shared/retailers/allocate";
import type { LmRawTransaction } from "../src/shared/lunchmoney/api";

let failures = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) {
    failures++;
    console.log(`FAIL ${name}\n  actual   ${JSON.stringify(actual)}\n  expected ${JSON.stringify(expected)}`);
  } else console.log(`ok   ${name}`);
}
function throws(name: string, fn: () => unknown) {
  try {
    fn();
    failures++;
    console.log(`FAIL ${name}: did not throw`);
  } catch {
    console.log(`ok   ${name}`);
  }
}

// --- amounts ------------------------------------------------------------------------
check("an outflow becomes LM-positive", lmAmount(-44.23), "44.23");
check("an inflow becomes LM-negative", lmAmount(12.5), "-12.50");
check("cents survive float noise", lmAmount(-(0.1 + 0.2)), "0.30");
check("zero has no sign", lmAmount(0), "0.00");

// --- transactions -------------------------------------------------------------------
const raw: LmRawTransaction = {
  id: 2112150650, date: "2026-10-19", amount: "88.4500", payee: "Amazon", original_name: "AMZN Mktp US*2X3AB",
  notes: null, category_id: 315162, plaid_account_id: 119805,
};
check("LM row → module row (sign flipped, ids as strings)", toTransaction(raw), {
  id: "2112150650", date: "2026-10-19", amount: -88.45, payee: "Amazon", importDescription: "AMZN Mktp US*2X3AB",
  categoryId: "315162", memo: "", accountId: "plaid:119805",
});
check("a refund is an inflow", toTransaction({ ...raw, amount: "-6.5600" }).amount, 6.56);
check("raw name equal to payee is not repeated", "importDescription" in toTransaction({ ...raw, original_name: "Amazon" }), false);
check("itemizable", notItemizableReason(raw), null);
check("split child is not", notItemizableReason({ ...raw, split_parent_id: 1 }), "Already split");
check("recurring is not", notItemizableReason({ ...raw, recurring_id: 9 }), "Recurring transactions can't be split");
check("pending is not", notItemizableReason({ ...raw, is_pending: true }), "Still pending");

// --- categories -----------------------------------------------------------------------
check(
  "options: no groups, no archived, grouped then named",
  categoryOptions([
    { id: 1, name: "Food", is_group: true },
    { id: 2, name: "Groceries", group_id: 1 },
    { id: 3, name: "Dining", group_id: 1 },
    { id: 4, name: "Old", archived: true },
    { id: 5, name: "Pets" },
  ]),
  [
    { id: "5", name: "Pets", group: null },
    { id: "3", name: "Dining", group: "Food" },
    { id: "2", name: "Groceries", group: "Food" },
  ]
);

// --- plan → LM write ------------------------------------------------------------------
const txn = { id: "2112150650", amount: -88.45, memo: "" };
const shares = allocateCharge([40, 20, 10], 88.45).map((s) => -s);
const lines: ItemizedLine[] = [
  { name: "Dog Bed, Large, Gray", amount: shares[0], categoryId: "10" },
  { name: "Greenies Original Large Natural Dog Treats, 36 oz", amount: shares[1], categoryId: "10" },
  { name: "Paper Towels", amount: shares[2], categoryId: "20" },
];
const plan = planItemize(txn, lines, "Amazon 113-1234567-1234567", "amazon");
const write = planLmWrite(txn, lines, plan);
check("two categories → a split", write.kind, "split");
if (write.kind === "split") {
  check("one child per category, LM sign", write.children.map((c) => [c.category_id, c.amount]), [[10, "75.81"], [20, "12.64"]]);
  check("children add up to the charge", write.children.reduce((t, c) => t + Math.round(Number(c.amount) * 100), 0), 8845);
  check("child notes name that portion's items", write.children.map((c) => c.notes), ["Dog Bed, Greenies Original Large Natural", "Paper Towels"]);
  check("parent keeps the full memo", write.parentNotes?.startsWith("Amazon 113-1234567-1234567: Dog Bed"), true);
}

const oneCat = lines.map((l) => ({ ...l, categoryId: "10" }));
const single = planLmWrite(txn, oneCat, planItemize(txn, oneCat, "Amazon 1", "amazon"));
check("one category → an update, not a split", single, { kind: "update", id: 2112150650, body: { category_id: 10, notes: "Amazon 1: Dog Bed, Large, Gray, Greenies Original Large Natural Dog Treats, 36 oz, Paper Towels" } });

const keepMemo = { ...txn, memo: "my note" };
check("an existing memo is left alone", planLmWrite(keepMemo, oneCat, planItemize(keepMemo, oneCat, "Amazon 1", "amazon")), { kind: "update", id: 2112150650, body: { category_id: 10 } });

const none = lines.map((l) => ({ ...l, categoryId: null }));
const nonePlan = planItemize(keepMemo, none, "Amazon 1", "amazon");
check("nothing categorized, memo kept → nothing to send", planLmWrite(keepMemo, none, nonePlan), { kind: "none" });

throws("a split that doesn't add up is refused", () =>
  planLmWrite(txn, lines, { ...plan, splits: plan.splits.map((s, i) => (i === 0 ? { ...s, amount: s.amount - 0.01 } : s)) })
);

console.log(failures ? `lm-adapt: ${failures} FAILED` : "lm-adapt: all checks passed");
process.exit(failures ? 1 : 0);

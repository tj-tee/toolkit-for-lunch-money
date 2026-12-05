/* eslint-disable */
// Retailer itemizing: sharing a charge across items, and matching charges to
// bank transactions. (The Amazon page parser has its own suite.)
import { allocateCharge } from "../src/shared/retailers/allocate";
import { looksLikeAmazon, matchCharges, type RetailCharge } from "../src/shared/retailers/match";
import { itemsMemo, planItemize, shortItemName, summaryMemo } from "../src/shared/retailers/itemize";
import { pairRefunds, pairedPurchase, purchasedItems } from "../src/shared/retailers/retail-review";
import type { Transaction } from "../src/shared/model";

let failures = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) {
    failures++;
    console.log(`FAIL ${name}\n  actual   ${JSON.stringify(actual)}\n  expected ${JSON.stringify(expected)}`);
  } else console.log(`ok   ${name}`);
}
const sum = (xs: number[]) => Math.round(xs.reduce((s, x) => s + x, 0) * 100) / 100;

// --- allocate ------------------------------------------------------------------
// $20 + $10 of items, $2.40 tax → $32.40 charged: each item carries its share of the tax.
check("proportional: tax follows price", allocateCharge([20, 10], 32.4), [21.6, 10.8]);
const awkward = allocateCharge([1, 1, 1], 10);
check("awkward cents still sum to the charge", [sum(awkward), awkward], [10, [3.34, 3.33, 3.33]]);
check("largest remainder, not first-come", allocateCharge([2, 1], 1), [0.67, 0.33]);
check("a single item takes the whole charge", allocateCharge([17.99], 19.47), [19.47]);
check("gift card: a smaller charge splits in the same proportions", allocateCharge([30, 10], 20), [15, 5]);
check("a free item carries nothing", allocateCharge([25, 0], 27.13), [27.13, 0]);
check("all-free shares equally", allocateCharge([0, 0], 3), [1.5, 1.5]);
const refund = allocateCharge([12, 8], -21.6);
check("a refund allocates negative shares", [refund, sum(refund)], [[-12.96, -8.64], -21.6]);
check("many items, odd total: exact", sum(allocateCharge([3.99, 12.49, 0.89, 7.25, 19.99], 48.17)), 48.17);
check("no items → nothing", allocateCharge([], 5), []);

// --- match ---------------------------------------------------------------------
let n = 0;
const txn = (date: string, amount: number, payee = "AMAZON MKTPL*AB12C", over: Partial<Transaction> = {}): Transaction => ({
  id: `t${n++}`, date, amount, payee, accountId: "card", categoryId: null, memo: "",
  ...over,
});
const charge = (key: string, date: string, amount: number): RetailCharge => ({ key, date, amount });

check("payee forms", ["AMAZON MKTPL*AB12C", "Amazon.com*2X3", "AMZN Mktp US*1A2", "Amazon Prime"].map((p) => looksLikeAmazon({ payee: p })), [true, true, true, true]);
check("…not lookalikes", ["Amazing Thai", "Walmart"].map((p) => looksLikeAmazon({ payee: p })), [false, false]);
check("raw description counts", looksLikeAmazon({ payee: "Shopping", importDescription: "PURCHASE AMZN MKTP US" }), true);

const posted = txn("2026-10-14", -34.56);
let r = matchCharges([charge("A-1", "2026-10-12", 34.56)], [posted], looksLikeAmazon);
check("posted two days later matches", r.matched.map((m) => [m.charge.key, m.transaction.id]), [["A-1", posted.id]]);
r = matchCharges([charge("A-1", "2026-10-12", 34.56)], [txn("2026-10-19", -34.56)], looksLikeAmazon);
check("a week later doesn't", r.matched.length, 0);
r = matchCharges([charge("A-1", "2026-10-12", 34.56)], [txn("2026-10-13", -34.57)], looksLikeAmazon);
check("a cent off doesn't", r.matched.length, 0);
r = matchCharges([charge("A-1", "2026-10-12", 34.56)], [txn("2026-10-13", -34.56, "Target")], looksLikeAmazon);
check("another store doesn't", r.matched.length, 0);
r = matchCharges([charge("R-1", "2026-10-12", -15)], [txn("2026-10-15", 15)], looksLikeAmazon);
check("a refund matches an inflow", r.matched.length, 1);

// Two same-amount charges a few days apart, two transactions: each to its nearest.
const t1 = txn("2026-10-03", -9.99), t2 = txn("2026-10-07", -9.99);
r = matchCharges([charge("B-2", "2026-10-06", 9.99), charge("B-1", "2026-10-02", 9.99)], [t2, t1], looksLikeAmazon);
check("one-to-one, nearest date", r.matched.map((m) => [m.charge.key, m.transaction.id]).sort(), [["B-1", t1.id], ["B-2", t2.id]]);
r = matchCharges([charge("C-1", "2026-10-02", 9.99), charge("C-2", "2026-10-02", 9.99)], [txn("2026-10-03", -9.99)], looksLikeAmazon);
check("two charges, one transaction → one unmatched charge", [r.matched.length, r.unmatchedCharges.length], [1, 1]);
const other = txn("2026-10-05", -42), old = txn("2026-08-01", -42);
r = matchCharges([charge("D-1", "2026-10-02", 10)], [txn("2026-10-03", -10), other, old], looksLikeAmazon);
check("leftover Amazon rows only within the fetched span", r.unmatchedTransactions.map((t) => t.id), [other.id]);

// --- itemize -------------------------------------------------------------------
const order = { id: "tx1", amount: -40, memo: "" };
const same = planItemize(order, [
  { name: "Dog food", amount: -30, categoryId: "pets" },
  { name: "Dog treats", amount: -10, categoryId: "pets" },
], "Amazon 112-1", "amazon");
check("one category → a plain category, no split", [same.categoryId, same.splits], ["pets", []]);
check("…memo names the order and items", same.memo, "Amazon 112-1: Dog food, Dog treats");
const mixed = planItemize(order, [
  { name: "Bananas", amount: -5, categoryId: "groceries" },
  { name: "Lamp", amount: -25, categoryId: "home" },
  { name: "Milk", amount: -10, categoryId: "groceries" },
], "Amazon 112-2", "amazon");
check("mixed → a split, same-category lines merged", [mixed.categoryId, mixed.splits.map((s) => [s.categoryId, s.amount])], [null, [["groceries", -15], ["home", -25]]]);
check("…the split adds up to the charge", sum(mixed.splits.map((s) => s.amount)), -40);
const partial = planItemize(order, [
  { name: "Mystery", amount: -15, categoryId: null },
  { name: "Lamp", amount: -25, categoryId: "home" },
], "Amazon 112-3", "amazon");
check("an unpicked line becomes an unassigned portion", partial.splits.map((s) => [s.categoryId, s.amount]), [[null, -15], ["home", -25]]);
check("…and teaches nothing", partial.memory.map((m) => m.id), ["lamp"]);
check("nothing picked → all one unassigned portion", planItemize(order, [{ name: "A", amount: -40, categoryId: null }], "x", "amazon").splits.map((s) => s.categoryId), [null]);
check("an existing memo is kept", planItemize({ ...order, memo: "birthday gift" }, [{ name: "A", amount: -40, categoryId: "gifts" }], "x", "amazon").memo, null);
check("long memos are trimmed", (planItemize(order, Array.from({ length: 30 }, (_, i) => ({ name: `Item number ${i}`, amount: -40 / 30, categoryId: "x" })), "Amazon 1", "amazon").memo ?? "").length <= 140, true);
check("item memory keys on the normalized name, once", planItemize(order, [
  { name: "  Dog   Food ", amount: -20, categoryId: "pets" },
  { name: "dog food", amount: -20, categoryId: "pets" },
], "x", "amazon").memory, [{ id: "dog food", name: "Dog   Food", categoryId: "pets", retailer: "amazon" }]);
const drift = planItemize({ id: "t", amount: -10, memo: "" }, [
  { name: "A", amount: -3.33, categoryId: "a" }, { name: "B", amount: -3.33, categoryId: "b" }, { name: "C", amount: -3.33, categoryId: "c" },
], "x", "amazon");
check("a split never fails to add up (drift goes to the largest)", sum(drift.splits.map((s) => s.amount)), -10);
// --- refund pairing --------------------------------------------------------------
const rItems = [{ name: "A", price: 10, quantity: 1 }, { name: "B", price: 20, quantity: 1 }, { name: "C", price: 5, quantity: 1 }, { name: "D", price: 7, quantity: 1 }];
check("pair: each refund equal to one returned item's taxed price is that item", pairRefunds(rItems, [1, 2], [-21.2, -5.3], 1.06), [{ indexes: [1], approximate: false }, { indexes: [2], approximate: false }]);
check("pair: untaxed refunds match too", pairRefunds(rItems, [0, 1], [-10], 1.06), [{ indexes: [0], approximate: false }]);
check("pair: one refund covering several returned items gets them all", pairRefunds(rItems, [0, 1, 2], [-37.1], 1.06), [{ indexes: [0, 1, 2], approximate: false }]);
check("pair: a matched refund leaves the others the rest", pairRefunds(rItems, [0, 2], [-5.3, -9.99], 1.06), [{ indexes: [2], approximate: false }, { indexes: [0], approximate: false }]);
check("pair: refunds in parts of one returned item are each that item", pairRefunds(rItems, [3], [-4, -3.42], 1.06), [{ indexes: [3], approximate: false }, { indexes: [3], approximate: false }]);
check("pair: two leftovers over two items can't be told apart — flagged", pairRefunds(rItems, [0, 1], [-1, -2], 1.06).map((p) => p.approximate), [true, true]);
check("pair: nothing marked returned → match among every item, else all, flagged", [pairRefunds(rItems, [], [-7.42], 1.06), pairRefunds(rItems, [], [-1], 1.06)[0].approximate], [[{ indexes: [3], approximate: false }], true]);
check("pair: ambiguous single matches aren't guessed", pairRefunds([{ name: "X", price: 5, quantity: 1 }, { name: "Y", price: 5, quantity: 1 }], [0, 1], [-5.3, -5.3], 1.06).map((p) => p.approximate), [true, true]);

const itemized = (id: string, date: string, amount: number, lines: { name: string; categoryId: string | null }[], orderIds = ["O1"]): Transaction => ({
  id, date, amount, payee: "Shop", accountId: "a", categoryId: null, memo: "",
  itemization: { retailer: "amazon", orderIds, lines: lines.map((l) => ({ ...l, amount: -1 })) },
});
const idx = purchasedItems([
  itemized("p2", "2026-05-02", -9, [{ name: "Dog Toy", categoryId: "fun" }]),
  itemized("p1", "2026-05-01", -9, [{ name: "Dog Toy (×2)", categoryId: "pets" }, { name: "Filter", categoryId: "home" }]),
  itemized("r1", "2026-05-09", 9, [{ name: "Dog Toy", categoryId: "refund-cat" }]),
]);
check("purchases: by order + item (the ×count ignored), earliest purchase wins", [pairedPurchase(idx, ["O1"], "Dog toy"), pairedPurchase(idx, ["O1"], "Filter")?.categoryId], [{ categoryId: "pets", date: "2026-05-01" }, "home"]);
check("purchases: refunds never count as purchases; other orders don't pair", [pairedPurchase(idx, ["O2"], "Dog Toy"), idx.size], [undefined, 2]);

// --- memo helpers ---------------------------------------------------------------
check("short name: before the comma, without sizes", [
  shortItemName("Greenies Original Large Natural Dog Dental Care Dog Treats, 36 oz (24 Treats)"),
  shortItemName("Pepperidge Farm Farmhouse Sourdough Bread, 24 oz Loaf"),
  shortItemName("Fresh Blueberries, 1 Pint Container"),
  shortItemName("(2 pack) GUNK Engine Degreaser Spray for All Vehicle Types, 15 oz"),
  shortItemName("Super Clean Tough Task Cleaner-Degreaser - 1 Gallon | 128 Fluid Ounces"),
  shortItemName("Great Value Spray Bottle, Plastic, 32 oz, Single Count (×2)"),
  shortItemName("Hi-grade Premium Gasoline"),
], [
  "Greenies Original Large Natural",
  "Pepperidge Farm Farmhouse Sourdough",
  "Fresh Blueberries",
  "GUNK Engine Degreaser Spray",
  "Super Clean Tough Task",
  "Great Value Spray Bottle (×2)",
  "Hi-grade Premium Gasoline",
]);
const memoLines = [
  { name: "Fresh Blueberries, 1 Pint Container", amount: -4.87 },
  { name: "Greenies Original Large Natural Dog Dental Care Dog Treats, 36 oz", amount: -42.21 },
  { name: "Pepperidge Farm Farmhouse Sourdough Bread, 24 oz Loaf", amount: -4.52 },
  { name: "Founders All Day IPA Session Ale, 15 Pack", amount: -20.65 },
  { name: "Fresh Banana, Each", amount: -1.2 },
];
check("summary: the biggest items first, then +N more", summaryMemo(memoLines), "Greenies Original Large Natural, Founders All Day IPA, Fresh Blueberries +2 more");
check("summary: one item is just its short name", summaryMemo([memoLines[0]]), "Fresh Blueberries");
check("summary: a refund says Return", summaryMemo([memoLines[1]], true), "Return: Greenies Original Large Natural");
check("summary: drops names to fit, never mid-word unless it must", summaryMemo(memoLines, false, 50), "Greenies Original Large Natural +4 more");
check("summary: no mutation of the lines", memoLines[0].name, "Fresh Blueberries, 1 Pint Container");
check("all items: the label and every full name", itemsMemo(memoLines.slice(0, 2), "Walmart 2000153-01126811"), "Walmart 2000153-01126811: Fresh Blueberries, 1 Pint Container, Greenies Original Large Natural Dog Dental Care Dog Treats, 36 oz");
check("all items: capped", itemsMemo(Array.from({ length: 80 }, (_, i) => ({ name: `Item number ${i}` })), "x").length <= 500, true);
check("memo override: written as given, even over an existing memo", planItemize({ ...order, memo: "old" }, [{ name: "A", amount: -40, categoryId: "x" }], "x", "amazon", "  New memo ").memo, "New memo");
check("memo override: unchanged text writes nothing", planItemize({ ...order, memo: "same" }, [{ name: "A", amount: -40, categoryId: "x" }], "x", "amazon", "same").memo, null);
check("memo override: empty clears a memo", planItemize({ ...order, memo: "old" }, [{ name: "A", amount: -40, categoryId: "x" }], "x", "amazon", "").memo, "");

console.log(failures === 0 ? `\nretail: all checks passed` : `\nretail: ${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);

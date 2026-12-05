/* eslint-disable */
// Amazon: charges (HTML rows + API JSON), invoices, and which items each card
// charge paid for — against real (redacted) pages captured October 2026.
import { readFileSync } from "node:fs";
import { fixture } from "./fixture";
import {
  assignChargeItems,
  chargeLines,
  mergeChargeBatches,
  parseAmazonApiEntries,
  parseAmazonChargeRows,
  parseAmazonDate,
  parseAmazonInvoice,
  parseMoneyText,
} from "../src/shared/retailers/amazon";
import { buildAmazonReview } from "../src/shared/retailers/amazon-review";
import { purchasedItems } from "../src/shared/retailers/retail-review";
import type { Transaction } from "../src/shared/model";

let failures = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) {
    failures++;
    console.log(`FAIL ${name}\n  actual   ${JSON.stringify(actual)}\n  expected ${JSON.stringify(expected)}`);
  } else console.log(`ok   ${name}`);
}
const read = (name: string) => readFileSync(fixture(`amazon/${name}`), "utf8");
const sum = (xs: number[]) => Math.round(xs.reduce((s, x) => s + x, 0) * 100) / 100;

// --- small parsers ---------------------------------------------------------------
check("dates, short and long", [parseAmazonDate("Oct 04, 2026"), parseAmazonDate("October 3, 2026"), parseAmazonDate("nope")], ["2026-10-04", "2026-10-03", null]);
check("money, signed and with commas", [parseMoneyText("-$55.95"), parseMoneyText("+$1,796.60"), parseMoneyText("$0.00"), parseMoneyText("x")], [-55.95, 1796.6, 0, null]);

// --- charges: HTML rows ------------------------------------------------------------
const rows = parseAmazonChargeRows(read("charges-rows.txt").split("\n---\n"));
check("rows: card charges only (gift card and Whole Foods dropped)", rows.map((c) => c.orderIds[0]), ["113-3334843-0474632", "113-5544306-5828236", "113-6954794-1194614", "113-6916225-1630654"]);
check("rows: a charge is money out", [rows[0].amount, rows[0].refund, rows[0].date, rows[0].descriptor, rows[0].method, rows[0].last4], [55.95, false, "2026-10-20", "AMZN Mktp US", "Discover it®", "0968"]);
check("rows: a refund is negative", [rows[1].amount, rows[1].refund], [-6.56, true]);
check("rows: the gift-card part of an order is not a bank charge", rows.filter((c) => c.orderIds[0] === "113-6954794-1194614").map((c) => c.amount), [283.31]);

// --- charges: API JSON -------------------------------------------------------------
const api = parseAmazonApiEntries(JSON.parse(read("charges-api.json")));
check("api: rewards points and gift cards dropped", api.every((c) => c.last4 !== null), true);
const multi = api.filter((c) => c.orderIds[0] === "114-3334006-9218629");
check("api: an order charged per shipment", multi.map((c) => c.amount).sort(), [13.7, 57.06]);
check("api: partial refunds stay separate", api.filter((c) => c.orderIds[0] === "114-5330713-1297007").map((c) => c.amount).sort(), [-8.52, -8.46, 85.13].sort());
const merged = mergeChargeBatches([rows, rows.slice(0, 2), api]);
check("merge: the same entry from two sources counts once", merged.filter((c) => c.orderIds[0] === "113-3334843-0474632").length, 1);
check("merge: keys are unique", new Set(merged.map((c) => c.key)).size, merged.length);
check("merge: two identical charges in one source both survive", mergeChargeBatches([[rows[0], rows[0]]]).length, 2);

// --- invoices ------------------------------------------------------------------------
const gift = parseAmazonInvoice(read("invoice-113-6954794-1194614.txt"))!;
check("invoice: header", [gift.orderId, gift.date], ["113-6954794-1194614", "2026-10-03"]);
check("invoice: summary (Grand Total is after the gift card)", [gift.subtotal, gift.tax, gift.grandTotal], [267.99, 25.46, 283.31]);
check("invoice: the one item", gift.items, [{ name: "Zojirushi Nw QAC18 10 Cup Induction Rice Cooker and Warmer (Black)", price: 267.99, quantity: 1 }]);
const shipped = parseAmazonInvoice(read("invoice-113-1564712-5886646.txt"))!;
check("invoice: two items", shipped.items.map((i) => i.price), [36.98, 139.98]);
const coupon = parseAmazonInvoice(read("invoice-114-2387160-0271458.txt"))!;
check("invoice: a coupon order still reads every item", [coupon.items.length >= 5, coupon.grandTotal], [true, 72.6]);
check("invoice: items add up to the subtotal", sum(coupon.items.map((i) => i.price)), coupon.subtotal);
const refunded = parseAmazonInvoice(read("invoice-114-5330713-1297007.txt"))!;
check("invoice: a returned order lists every item, Refund Total doesn't confuse it", [refunded.items.length, refunded.grandTotal, sum(refunded.items.map((i) => i.price))], [6, 85.13, 80.31]);
const points = parseAmazonInvoice(read("invoice-114-6467841-6554633.txt"))!;
check("invoice: paid with points → Grand Total $0.00", [points.grandTotal, points.items.length], [0, 1]);
check("not an invoice → null", parseAmazonInvoice("Sign in or create account"), null);
check("quantity markers", parseAmazonInvoice("Order placed October 3, 2026  Order # 113-0000000-0000000\n2 of: Batteries\nSold by: X\n$9.98")!.items, [{ name: "Batteries", price: 9.98, quantity: 2 }]);

// --- which items each charge paid for ----------------------------------------------------
// $36.98 is the untaxed larvae; $150.48 is the chainsaw + tax.
check("shipments: the amounts settle it", assignChargeItems([36.98, 139.98], [150.48, 36.98]), [{ itemIndexes: [1], approximate: false }, { itemIndexes: [0], approximate: false }]);
const oil = parseAmazonInvoice(read("invoice-114-3334006-9218629.txt"))!;
check("shipments: oil extractor and dog balls, each with its tax", assignChargeItems(oil.items.map((i) => i.price), [57.06, 13.7]).map((a) => a.itemIndexes), [[0], [1]]);
check("one charge covers every item", assignChargeItems([1, 2, 3], [6.42]), [{ itemIndexes: [0, 1, 2], approximate: false }]);
check("no clean split → every item, flagged", assignChargeItems([10, 10], [50, 5]).every((a) => a.approximate && a.itemIndexes.length === 2), true);
check("more charges than items → flagged", assignChargeItems([10], [5, 5]).every((a) => a.approximate), true);

// --- lines --------------------------------------------------------------------------
const lines = chargeLines(shipped.items, [1], 150.48, "Amazon order");
check("lines: one item takes the whole charge", lines.map((l) => [l.name.slice(0, 13), l.share]), [["Worx WG323 20", 150.48]]);
const couponLines = chargeLines(coupon.items, coupon.items.map((_, i) => i), coupon.grandTotal, "x");
check("lines: shares add up to the charge exactly", sum(couponLines.map((l) => l.share)), 72.6);
check("lines: no items → one line for the order", chargeLines([], [], 9.99, "Amazon order 113-1"), [{ name: "Amazon order 113-1", share: 9.99 }]);

// --- the review cards ------------------------------------------------------------------
let tn = 0;
const bank = (date: string, amount: number, payee = "AMZN Mktp US*2X3", over: Partial<Transaction> = {}): Transaction => ({
  id: `b${tn++}`, date, amount, payee, accountId: "card", categoryId: null, memo: "", ...over,
});
const valid = new Set(["tools", "pets", "garden", "fun"]);
const saw = bank("2026-03-31", -150.48), grubs = bank("2026-04-01", -36.98);
const review = buildAmazonReview(api, [shipped], [saw, grubs], [{ id: "worx wg323 20v power share 10\" cordless pole/chain saw with auto-tension (battery & charger included)", name: "Worx", categoryId: "tools", retailer: "amazon" }], valid);
const cardFor = (t: Transaction) => review.cards.find((c) => c.transaction.id === t.id)!;
check("review: each shipment's charge finds its transaction", [!!cardFor(saw), !!cardFor(grubs)], [true, true]);
check("review: the chainsaw charge lists only the chainsaw, in the transaction's sign", cardFor(saw).lines.map((l) => [l.name.slice(0, 4), l.amount]), [["Worx", -150.48]]);
check("review: item memory pre-fills its category", cardFor(saw).lines[0].categoryId, "tools");
check("review: an unknown item starts with no category", cardFor(grubs).lines.map((l) => [l.amount, l.categoryId]), [[-36.98, null]]);
check("review: the lines always add up to the transaction", review.cards.every((c) => sum(c.lines.map((l) => l.amount)) === c.transaction.amount), true);
const already = buildAmazonReview(api, [shipped], [bank("2026-04-01", -36.98, "AMZN Mktp US", { categoryId: "pets" })], [], valid);
check("review: an already-categorized transaction defaults to its category", already.cards[0].lines[0].categoryId, "pets");
const refundTxn = bank("2026-07-21", 8.46);
const withRefund = buildAmazonReview(api, [refunded], [refundTxn], [], valid);
const rc = withRefund.cards[0];
check("review: a refund equal to one item's taxed price is that item, as an inflow", [rc.refund, rc.approximate, rc.lines.length, rc.lines[0].amount], [true, false, 1, 8.46]);
const odd = buildAmazonReview(
  [{ key: "r", date: "2026-07-20", amount: -5, orderIds: ["114-5330713-1297007"], descriptor: "AMZN Mktp US", method: "Visa", last4: "6870", refund: true }],
  [refunded], [bank("2026-07-21", 5)], [], valid
).cards[0];
check("review: a refund matching no single item lists the returned items (only those)", [odd.lines.map((l) => l.name.slice(0, 8)), sum(odd.lines.map((l) => l.amount))], [["Limberun", "SIMARI W"], 5]);
const keptOrder = { ...refunded, returnedIndexes: [] };
const unmarked = buildAmazonReview(
  [{ key: "r", date: "2026-07-20", amount: -5, orderIds: ["114-5330713-1297007"], descriptor: "AMZN Mktp US", method: "Visa", last4: "6870", refund: true }],
  [keptOrder], [bank("2026-07-21", 5)], [], valid
).cards[0];
check("review: no item marked returned and no match → every item, flagged", [unmarked.approximate, unmarked.lines.length], [true, 6]);

// Refunds pair with returned items, and default to the category the purchase gave them.
check("invoice: the items under Return complete / Refund issued are the returned ones", refunded.returnedIndexes.map((i) => refunded.items[i].name.slice(0, 8)), ["Limberun", "SIMARI W"]);
const both = buildAmazonReview(api.filter((c) => c.orderIds[0] === "114-5330713-1297007"), [refunded], [bank("2026-07-21", 8.46), bank("2026-07-30", 8.52)], [], valid);
check("refunds: $8.46 is the SIMARI shoes (taxed), $8.52 the Limberun pair left over", both.cards.filter((c) => c.refund).map((c) => [c.transaction.amount, c.lines.map((l) => l.name.slice(0, 8)), c.approximate]).sort(), [[8.46, ["SIMARI W"], false], [8.52, ["Limberun"], false]]);
const purchaseTxn = bank("2026-07-18", -85.13, "AMZN Mktp US", {
  categoryId: null,
  itemization: { retailer: "amazon", orderIds: ["114-5330713-1297007"], lines: [{ name: refunded.items[5].name, amount: -8.46, categoryId: "fun" }, { name: refunded.items[4].name, amount: -9.52, categoryId: "garden" }] },
});
const paired = buildAmazonReview(api.filter((c) => c.orderIds[0] === "114-5330713-1297007" && c.refund), [refunded], [bank("2026-07-21", 8.46)], [{ id: "simari water shoes", name: "x", categoryId: "pets", retailer: "amazon" }], valid, purchasedItems([purchaseTxn]));
check("refunds: a refund line takes the category its purchase was itemized to, and says so", [paired.cards[0].lines[0].categoryId, paired.cards[0].lines[0].pairedWith], ["fun", "2026-07-18"]);
const audible = buildAmazonReview(
  [{ key: "a", date: "2026-10-01", amount: 14.95, orderIds: ["113-0000000-0000001"], descriptor: "Audible", method: "Discover it®", last4: "0968", refund: false }],
  [],
  [bank("2026-10-02", -14.95, "AUDIBLE*AB12CD")],
  [],
  valid
);
check("review: Audible posts under its own name and still matches", [audible.cards.length, audible.cards[0]?.lines.map((l) => l.name)], [1, ["Amazon order 113-0000000-0000001"]]);
check("review: a stale remembered category is ignored", buildAmazonReview(api, [shipped], [bank("2026-03-31", -150.48)], [{ id: "worx wg323 20v power share 10\" cordless pole/chain saw with auto-tension (battery & charger included)", name: "x", categoryId: "deleted", retailer: "amazon" }], valid).cards[0].lines[0].categoryId, null);
check("review: unmatched charges and transactions are reported", [review.unmatchedCharges.length > 0, buildAmazonReview(api, [], [bank("2026-10-05", -1.23)], [], valid).unmatchedTransactions.length], [true, 0]);
console.log(failures === 0 ? `\namazon: all checks passed` : `\namazon: ${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);

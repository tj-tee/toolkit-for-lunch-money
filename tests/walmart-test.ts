/* eslint-disable */
// Walmart: purchase history, order details, and how an order's card charges
// (order + separate driver tip) become itemized review cards — against real
// (redacted) data captured October 2026.
import { readFileSync } from "node:fs";
import { fixture } from "./fixture";
import {
  buildWalmartReview,
  looksLikeWalmart,
  parseWalmartLedger,
  parseWalmartOrder,
  parseWalmartPurchaseHistory,
  walmartChargeSets,
  walmartListCents,
} from "../src/shared/retailers/walmart";
import { chargeLines, partLines, purchasedItems } from "../src/shared/retailers/retail-review";
import type { Transaction } from "../src/shared/model";

let failures = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) {
    failures++;
    console.log(`FAIL ${name}\n  actual   ${JSON.stringify(actual)}\n  expected ${JSON.stringify(expected)}`);
  } else console.log(`ok   ${name}`);
}
const json = (name: string) => JSON.parse(readFileSync(fixture(`walmart/${name}`), "utf8"));
const roundTo = (n: number) => Math.round(n * 100) / 100;
const sum = (xs: number[]) => Math.round(xs.reduce((s, x) => s + x, 0) * 100) / 100;

// --- purchase history ----------------------------------------------------------------
const lists = json("purchase-history.json").pages.flatMap((p: any) => parseWalmartPurchaseHistory(p));
check("history: every order on every page", lists.length, 20);
const delivery = lists.find((o: any) => o.displayId === "2000153-01126811")!;
check("history: a delivery order", [delivery.id, delivery.isInStore, delivery.date, delivery.orderTotal, delivery.tip, delivery.paid], ["200015301126811", false, "2026-10-24", 159.67, 5, [154.67]]);
const fuelList = lists.find((o: any) => o.displayId === "4310-4576-4993-3751-9012")!;
check("history: an in-store order, no tip, no payment amount", [fuelList.isInStore, fuelList.tip, fuelList.paid], [true, 0, []]);
check("history: the store's day, not UTC's", lists.find((o: any) => o.displayId === "2000155-76099382")!.date, "2026-09-28");
check("history: float noise rounded", lists.find((o: any) => o.displayId === "2000151-20393703")!.orderTotal, 109.8);
check("history: amounts worth opening — total, total−tip, tip", walmartListCents(delivery), [15967, 15467, 500]);
check("history: nonsense in, nothing out", [parseWalmartPurchaseHistory(null), parseWalmartPurchaseHistory({ orders: [{}] })], [[], []]);

// --- order details -------------------------------------------------------------------
const groceries = parseWalmartOrder(json("order-200015301126811.json"))!;
check("detail: every item, Σ line prices = subtotal", [groceries.items.length, sum(groceries.items.map((i) => i.price)), groceries.subtotal], [17, 135.46, 135.46]);
check("detail: totals (grand total excludes the tip)", [groceries.tax, groceries.grandTotal, groceries.tip, groceries.deliveryDate], [9.21, 154.67, 5, "2026-10-24"]);
const fuel = parseWalmartOrder(json("order-43104576499337519012.json"))!;
check("detail: fuel — fractional gallons, Gas Savings in the total", [fuel.isInStore, fuel.items[0].quantity, fuel.items[0].price, fuel.grandTotal, fuel.tip], [true, 13.798, 56.97, 55.59, 0]);
check("detail: not an order", parseWalmartOrder({}), null);

// --- charges -------------------------------------------------------------------------
const sets = walmartChargeSets(delivery, groceries);
check("charges: order + tip, then the two as one", sets.map((s) => s.map((r) => [r.charge.kind, r.charge.amount])), [[["order", 154.67], ["tip", 5]], [["combined", 159.67]]]);
const orderLines = chargeLines(sets[0][0].items, sets[0][0].indexes, 154.67, "x");
check("charges: the order's lines carry tax + Express fee, summing to the charge", [orderLines.length, sum(orderLines.map((l) => l.share))], [17, 154.67]);
check("charges: the tip is its own line", chargeLines(sets[0][1].items, sets[0][1].indexes, 5, "x"), [{ name: "Driver tip", share: 5 }]);
const combinedLines = chargeLines(sets[1][0].items, sets[1][0].indexes, 159.67, "x");
check("charges: combined — the tip exactly, items share the rest", [combinedLines.at(-1), sum(combinedLines.map((l) => l.share))], [{ name: "Driver tip", share: 5 }, 159.67]);
check("charges: fuel is one charge with the discounted price", walmartChargeSets(fuelList, fuel).map((s) => s.map((r) => r.charge.amount)), [[55.59]]);
check("charges: fuel's gallons aren't shown as a ×count", chargeLines(fuel.items, [0], 55.59, "x"), [{ name: "Hi-grade Premium Gasoline", share: 55.59 }]);
const changed = lists.find((o: any) => o.displayId === "2000151-20393703")!;
check("charges: a payment amount that's neither reading is tried last, flagged", walmartChargeSets(changed, null).map((s) => s.map((r) => [r.charge.kind, r.charge.amount, r.approximate])), [[["order", 104.16, false], ["tip", 5.64, false]], [["combined", 109.8, false]], [["paid", 162.84, false]]]);
check("charges: no details → one line naming the order", chargeLines([], [], 44.19, "Walmart order 2000151-72449734"), [{ name: "Walmart order 2000151-72449734", share: 44.19 }]);

// --- charge history ------------------------------------------------------------------
const ledgerOf = (id: string) => parseWalmartLedger(json(`ledger-${id}.json`));
check("ledger: final charges only — temporary holds are not charges", ledgerOf("200015301126811"), [{ date: "2026-10-24", kind: "order", amount: 154.67, card: "DISCOVER Ending in 0968" }]);
const pieces = ledgerOf("200015120393703");
check("ledger: an order charged in four pieces, a tip a day later, four refunds", [pieces.filter((l) => l.kind === "order").map((l) => l.amount), pieces.filter((l) => l.kind === "tip").map((l) => [l.date, l.amount]), pieces.filter((l) => l.kind === "refund").map((l) => l.amount)], [[123.58, 12.77, 14.51, 6.34], [["2026-10-13", 5.64]], [-32.47, -12.77, -1.46, -6.34]]);
check("ledger: the pieces and refunds net to the order total", sum(pieces.filter((l) => l.kind !== "tip").map((l) => l.amount)), 104.16);
check("ledger: nonsense in, nothing out", [parseWalmartLedger(null), parseWalmartLedger({ paymentMethodsLedgers: [{}] })], [[], []]);

const unavailable = parseWalmartOrder(json("order-200015366811535.json"))!;
check("detail: unavailable items were never charged and are left out", [unavailable.items.length, sum(unavailable.items.map((i) => i.price)), unavailable.subtotal], [22, 115.65, 115.65]);
const returned = parseWalmartOrder(json("order-200015120393703.json"), json("ledger-200015120393703.json"))!;
check("detail: returned items keep their refund day", returned.returns.map((r) => [r.date, r.indexes.map((i) => returned.items[i].price)]).sort((x, y) => String(x[0]).localeCompare(String(y[0]))), [["2026-10-12", [2.14, 12.24, 5.78, 9.96]], ["2026-10-15", [19.97]]]);
check("detail: the charge history rides along", returned.ledger?.length, 9);

const ledgerSets = walmartChargeSets(null, returned);
check("charges: with a charge history there is one reading — exactly its lines", [ledgerSets.length, ledgerSets[0].map((r) => [r.charge.kind, r.charge.amount])], [1, pieces.map((l) => [l.kind, l.amount])]);
const refundOn = (amount: number) => ledgerSets[0].find((r) => r.charge.amount === amount)!;
const refundLines = (amount: number) => chargeLines(refundOn(amount).items, refundOn(amount).indexes, Math.abs(amount), refundOn(amount).fallbackName);
check("charges: a refund lists the items returned that day, summing to it", [refundLines(-32.47).map((l) => l.name.slice(0, 12)), sum(refundLines(-32.47).map((l) => l.share)), refundOn(-32.47).charge.refund], [["Great Value ", "Mainstays Br", "Dave's Kille", "(2 pack) GUN"], 32.47, true]);
check("charges: each partial refund of one returned item is that item", [-12.77, -1.46, -6.34].map((a) => [refundLines(a).map((l) => l.name.slice(0, 5)), refundOn(a).approximate]), [[["Tyson"], false], [["Tyson"], false], [["Tyson"], false]]);
const ledgerTip = ledgerSets[0].find((r) => r.charge.kind === "tip")!;
check("charges: the ledger's tip is the driver-tip line", chargeLines(ledgerTip.items, ledgerTip.indexes, 5.64, "x"), [{ name: "Driver tip", share: 5.64 }]);

const threePiece = walmartChargeSets(null, parseWalmartOrder(json("order-200015505083625.json"), json("ledger-200015505083625.json")))[0];
const orderPieces = threePiece.filter((r) => r.charge.kind === "order");
check("pieces: an order charged in pieces is one group over the whole order (pieces aren't items)", [orderPieces.map((r) => r.charge.amount), orderPieces.map((r) => r.group?.key), orderPieces[0].group?.total, orderPieces.every((r) => r.indexes.length === 9 && !r.approximate)], [[0.43, 19.68, 60.25], Array(3).fill("walmart:200015505083625:pieces"), 80.36, true]);
check("pieces: the tip is never part of the group", threePiece.find((r) => r.charge.kind === "tip")!.group, undefined);
check("pieces: a single order charge is not grouped", walmartChargeSets(null, parseWalmartOrder(json("order-200015301126811.json"), json("ledger-200015301126811.json")))[0][0].group, undefined);
const whole = chargeLines(orderPieces[0].items, orderPieces[0].indexes, 80.36, "x");
check("pieces: the order's lines are real item shares of the whole order", [whole.find((l) => l.name.startsWith("Saint-Gobain"))!.share, sum(whole.map((l) => l.share))], [18.98, 80.36]);
const scaled = partLines(whole.map((l) => ({ amount: -l.share, categoryId: l.name.startsWith("Saint") ? "home" : "groceries" })), -19.68);
check("pieces: each piece is the order's lines scaled to it, to the cent", [sum(scaled.map((l) => l.amount)), scaled[0].amount], [-19.68, -4.65]);

// --- names ---------------------------------------------------------------------------
const named = (payee: string) => looksLikeWalmart({ payee, importDescription: undefined });
check("names: Walmart's statement names", ["WAL-MART #1234", "WALMART.COM 8009256278", "Wm Supercenter #100", "Walmart", "Waltham Pizza", "Amazon"].map(named), [true, true, true, true, false, false]);

// --- the review ----------------------------------------------------------------------
let tn = 0;
const bank = (date: string, amount: number, payee = "WALMART.COM", over: Partial<Transaction> = {}): Transaction => ({
  id: `b${tn++}`, date, amount, payee, accountId: "card", categoryId: null, memo: "", ...over,
});
const valid = new Set(["groceries", "pets", "fuel", "tips"]);
const memory = [{ id: "driver tip", name: "Driver tip", categoryId: "tips", retailer: "walmart" }];

const main = bank("2026-10-25", -154.67), tipTxn = bank("2026-10-26", -5), gas = bank("2026-10-24", -55.59, "WAL-MART #0123"), other = bank("2026-10-20", -12.34);
const review = buildWalmartReview(lists, [groceries, fuel], [main, tipTxn, gas, other], memory, valid);
const cardFor = (t: Transaction) => review.cards.find((c) => c.transaction.id === t.id);
check("review: the order, its tip and the fuel each find their transaction", [cardFor(main)?.charge.kind, cardFor(tipTxn)?.charge.kind, cardFor(gas)?.charge.kind], ["order", "tip", "order"]);
check("review: lines in the transaction's sign, summing to it", [cardFor(main)!.lines.length, sum(cardFor(main)!.lines.map((l) => l.amount))], [17, -154.67]);
check("review: item memory fills the tip's category", cardFor(tipTxn)!.lines[0].categoryId, "tips");
check("review: a Walmart transaction no order explains is listed", review.unmatchedTransactions.map((t) => t.id), [other.id]);
check("review: orders with no transaction list their charges", review.unmatchedCharges.some((c) => c.orderIds[0] === "2000155-05083625"), true);

// Charged in pieces: every piece, the tip and each refund find their own transaction.
const returnedList = lists.find((o: any) => o.id === "200015120393703")!;
const piecesTxns = [bank("2026-10-13", -123.58), bank("2026-10-13", -14.51), bank("2026-10-14", -12.77), bank("2026-10-13", -6.34), bank("2026-10-14", -5.64), bank("2026-10-14", 32.47), bank("2026-10-17", 12.77), bank("2026-10-17", 1.46), bank("2026-10-17", 6.34)];
const pieceReview = buildWalmartReview([returnedList], [returned], piecesTxns, memory, valid);
const orderCard = pieceReview.cards.find((c) => c.charge.kind === "order")!;
check("review: a piecemeal order — the four pieces are one card, plus the tip and four refunds; nothing unmatched", [pieceReview.cards.length, pieceReview.unmatchedCharges.length, orderCard.parts.map((p) => p.transaction.amount)], [6, 0, [-123.58, -14.51, -12.77, -6.34]]);
check("review: the order card lists every item over the whole order", [orderCard.lines.length, sum(orderCard.lines.map((l) => l.amount)), orderCard.groupTotal], [20, -157.2, 157.2]);
check("review: the $12.77 piece and the $12.77 refund each find their own row", [orderCard.parts.some((p) => p.transaction.amount === -12.77), pieceReview.cards.find((c) => c.transaction.amount === 12.77)?.charge.kind], [true, "refund"]);
const someMatched = buildWalmartReview([returnedList], [returned], [piecesTxns[0]], memory, valid);
check("review: with one piece in the bank so far, the card still shows the whole order", [someMatched.cards.find((c) => c.charge.kind === "order")!.parts.length, sum(someMatched.cards.find((c) => c.charge.kind === "order")!.lines.map((l) => l.amount))], [1, -157.2]);
const laterPiece = buildWalmartReview([returnedList], [returned], [piecesTxns[1]], memory, valid, purchasedItems([{ ...piecesTxns[0], itemization: { retailer: "walmart", orderIds: ["2000151-20393703"], lines: [{ name: "Vibrant Life Economy Blend Wild Bird Seed with Black Oil Sunflower, 20 lb Bag", amount: -9.5, categoryId: "pets" }] } }]));
check("review: a later piece of an itemized order defaults to the categories already chosen", laterPiece.cards.find((c) => c.charge.kind === "order")!.lines.find((l) => l.name.startsWith("Vibrant"))!.categoryId, "pets");
check("review: a refund card is an inflow over the returned items", pieceReview.cards.find((c) => c.transaction.amount === 32.47)!.lines.map((l) => l.amount).reduce((a, b) => a + b, 0).toFixed(2), "32.47");

const piecePurchases = purchasedItems([{ ...piecesTxns[0], itemization: { retailer: "walmart", orderIds: ["2000151-20393703"], lines: [{ name: "Mainstays Breck 20-Piece Stainless Steel Flatware Set, Service for 4", amount: -13, categoryId: "groceries" }] } }]);
const pairedRefund = buildWalmartReview([returnedList], [returned], [bank("2026-10-14", 32.47)], memory, valid, piecePurchases).cards[0];
check("review: a Walmart refund line takes its purchase's category", pairedRefund.lines.map((l) => [l.name.slice(0, 9), l.categoryId, l.pairedWith ?? null]), [["Great Val", null, null], ["Mainstays", "groceries", "2026-10-13"], ["Dave's Ki", null, null], ["(2 pack) ", null, null]]);

const together = buildWalmartReview([delivery], [groceries], [bank("2026-10-25", -159.67)], memory, valid);
check("review: the order and tip as one charge — combined reading", [together.cards.length, together.cards[0]?.charge.kind, together.cards[0]?.lines.at(-1)], [1, "combined", { name: "Driver tip", amount: -5, categoryId: "tips" }]);
check("review: a combined match doesn't also list the order and tip as missing", together.unmatchedCharges.length, 0);

const tipLater = buildWalmartReview([delivery], [groceries], [bank("2026-10-25", -154.67)], memory, valid);
check("review: the tip not posted yet is a charge with no transaction", [tipLater.cards.length, tipLater.unmatchedCharges.map((c) => c.kind)], [1, ["tip"]]);

const late = buildWalmartReview([delivery], [groceries], [bank("2026-11-10", -154.67)], memory, valid);
check("review: a charge more than 10 days on isn't matched", late.cards.length, 0);
const amazonRow = buildWalmartReview([delivery], [groceries], [bank("2026-10-25", -154.67, "AMZN Mktp US")], memory, valid);
check("review: same amount from another store isn't matched", amazonRow.cards.length, 0);
check("review: no mutation of the inputs", [delivery.paid.length, groceries.items.length], [1, 17]);

// --- bank rows that combine charges; refunds the charge history leaves out --------------
const withLedger = (id: string) => parseWalmartOrder(json(`order-${id}.json`), json(`ledger-${id}.json`))!;
const bigRefund = withLedger("200015283478752");
check("refund total: read from priceDetails.refund", [bigRefund.refundTotal, returned.refundTotal], [110.92, 53.04]);
const bigSets = walmartChargeSets(null, bigRefund)[0];
const missingRefund = bigSets.find((r) => r.charge.notInHistory)!;
check("a refund missing from the charge history is added: total − listed refunds, on the refund day no listed refund covers", [missingRefund.charge.amount, missingRefund.charge.date, missingRefund.charge.refund, missingRefund.charge.key.endsWith(":refund-missing")], [-104.53, "2026-09-19", true, true]);
check("…paired with the item returned that day", missingRefund.indexes.map((i) => missingRefund.items[i].name.slice(0, 20)), [bigRefund.items[bigRefund.returns.find((r) => r.date === "2026-09-19")!.indexes[0]].name.slice(0, 20)]);
check("no synthetic refund when the charge history lists them all", walmartChargeSets(null, returned)[0].some((r) => r.charge.notInHistory), false);
const bigList = lists.find((o: any) => o.id === "200015283478752");
const refundReview = buildWalmartReview(bigList ? [bigList] : [], [bigRefund], [bank("2026-09-21", 104.53)], memory, valid);
check("the +$104.53 bank refund matches it", [refundReview.cards.length, refundReview.cards[0]?.charge.notInHistory, sum(refundReview.cards[0]?.lines.map((l) => l.amount) ?? [])], [1, true, 104.53]);

const combinedOrder = withLedger("200015178760351");
const combo = buildWalmartReview([], [combinedOrder], [bank("2026-10-19", -80.25)], memory, valid);
const comboCard = combo.cards[0];
check("−$80.25 = three pieces + the tip posted as one row → one card", [combo.cards.length, comboCard?.charge.kind, comboCard?.charge.covers.length, combo.unmatchedCharges.length], [1, "lines", 4, 0]);
check("…its lines add up to the row, the tip exactly", [sum(comboCard.lines.map((l) => l.amount)), comboCard.lines.find((l) => l.name === "Driver tip")?.amount, comboCard.lines.length], [-80.25, -4.27, combinedOrder.items.length + 1]);

const pieceTip = withLedger("200015302280865");
const pt = buildWalmartReview([], [pieceTip], [bank("2026-09-18", -117.63)], memory, valid);
check("−$117.63 = one piece + the tip; the $4.08 piece stays unmatched", [pt.cards.length, pt.cards[0]?.charge.amount, pt.unmatchedCharges.map((c) => c.amount)], [1, 117.63, [4.08]]);
check("…no Driver-tip line is lost, items share the $109.75", [pt.cards[0].lines.find((l) => l.name === "Driver tip")?.amount, roundTo(sum(pt.cards[0].lines.filter((l) => l.name !== "Driver tip").map((l) => l.amount)))], [-7.88, -109.75]);
const singles = buildWalmartReview([], [pieceTip], [bank("2026-09-16", -109.75), bank("2026-09-17", -7.88), bank("2026-09-16", -4.08)], memory, valid);
check("when the charges post separately they match one by one — the subset pass steals nothing", [singles.cards.length, singles.cards.every((c) => c.charge.kind !== "lines"), singles.unmatchedCharges.length], [2, true, 0]);
check("a subset never mixes orders: two orders' tips summed is no match", buildWalmartReview([], [combinedOrder, pieceTip], [bank("2026-10-16", -(4.27 + 7.88))], memory, valid).cards.length, 0);
check("a subset never includes a refund", buildWalmartReview([], [bigRefund], [bank("2026-09-20", -(38.57 - 6.39))], memory, valid).cards.filter((c) => c.charge.kind === "lines").length, 0);
check("amounts nothing adds up to stay unmatched", buildWalmartReview([], [combinedOrder, pieceTip, bigRefund], [bank("2026-10-14", -0.86), bank("2026-09-28", -81.41)], memory, valid).unmatchedTransactions.length, 2);

console.log(failures === 0 ? `\nwalmart: all checks passed` : `\nwalmart: ${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);

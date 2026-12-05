// Walmart orders → itemized charges. Pure; the browser half is
// `walmart-capture.ts`.
//
// What walmart.com gives us (verified against the live site, October 2026):
// - **Purchase history** (`/orders`): `__NEXT_DATA__` → `purchaseHistory`
//   (later pages: the `PurchaseHistoryV3` GraphQL response). Each order has
//   its id, date, `isInStore`, `orderTotal` (the tip included) and `driverTip`.
// - **Order details** (`/orders/<id>`, in-store `…?groupId=0&storePurchase=true`):
//   `initialData.data.order` with every item's line price (Σ = subtotal; fuel
//   has a fractional quantity) and `priceDetails` — subtotal, tax, fees
//   ("Express"), discounts ("Gas Savings") and `grandTotal`, which **excludes
//   the driver tip**: the tip is "charged separately after delivery". Each
//   group's `categories` say what happened to its items: `REGULAR` /
//   `WEIGHT_ADJUSTED` / substitutions were charged, `UNAVAILABLE` never was,
//   `RETURNED` was charged and refunded ("Refund issued on Oct 12").
// - **Charge history** (online orders: the "Charge history" panel, which
//   loads `getOrderLedger`): the card charges as the bank will see them —
//   `FINAL_CHARGES` lines `ORDER_CHARGE` (an order is often charged in
//   **several pieces**, e.g. $123.58 + $14.51 + $12.77 + $6.34),
//   `ADDITIONAL_DRIVER_TIP` (a day later) and `ORDER_ADJUSTMENT_REFUND`
//   (refunds, inflows). `TEMPORARY_HOLDS` are authorizations, never charges.
//
// With a charge history every final line is a charge to match. Without one
// (in-store purchases have none; or it couldn't be read) the charges are
// derived: the order and its tip as two charges, the two as one, or the
// payment line's amount — tried in order (`walmartChargeSets`), stopping at
// the first that matches a transaction.

import type { ItemCategory, Transaction } from "../model";
import { addDays, roundMoney } from "../money";
import { parseAmazonDate } from "./amazon";
import { buildRetailReview, pairRefunds, type OrderCharge, type PurchaseIndex, type ResolvedCharge, type RetailItem, type Review, type ReviewCard } from "./retail-review";

/** Walmart charges post on the order day or up to ~10 days later (shipped orders charge when they ship). */
export const WALMART_POST_WINDOW = { before: 1, after: 10 } as const;

export const DRIVER_TIP_LINE = "Driver tip";

/** One order as the purchase-history list shows it. */
export interface WalmartListOrder {
  /** Internal id used in URLs ("200015301126811"). */
  id: string;
  /** As Walmart displays it ("2000153-01126811"). */
  displayId: string;
  isInStore: boolean;
  /** `YYYY-MM-DD`, the store's local day. */
  date: string;
  /** Order total including the driver tip. */
  orderTotal: number;
  tip: number;
  /** Amounts the payment line shows ("$154.67"). */
  paid: number[];
}

export interface WalmartOrder {
  id: string;
  displayId: string;
  isInStore: boolean;
  date: string;
  /** `YYYY-MM-DD` the order was delivered, when it was. */
  deliveryDate: string | null;
  items: RetailItem[];
  subtotal: number;
  tax: number;
  /** The card charge for the order, without the tip. */
  grandTotal: number;
  tip: number;
  /** Returned items, by the day the refund was issued (indexes into `items`). */
  returns: { date: string | null; indexes: number[] }[];
  /** The order's final card charges, from its charge history; null when there is none. */
  ledger: WalmartLedgerLine[] | null;
  /**
   * Everything refunded on the order (`priceDetails.refund`), positive. The
   * charge history can leave a refund out (seen live: a $110.92 refund total
   * with only $6.39 of it listed), so the difference is matched too.
   */
  refundTotal: number;
}

export interface WalmartLedgerLine {
  /** `YYYY-MM-DD` Walmart charged (or refunded) the card. */
  date: string;
  kind: "order" | "tip" | "refund";
  /** Positive = a charge, negative = a refund. */
  amount: number;
  /** "Discover Ending in 0968". */
  card: string;
}

export type WalmartChargeKind = "order" | "tip" | "refund" | "combined" | "paid" | "lines";

export interface WalmartCharge extends OrderCharge {
  /** `lines` = several of an order's charges the bank posted as one row. */
  kind: WalmartChargeKind;
  /**
   * The order-level charges this one stands for — a charge-history line
   * covers itself; a derived "order + tip as one" covers both. A reading is
   * only tried when none of what it covers has matched already.
   */
  covers: string[];
  /** A refund worked out from the order's refund total: the charge history doesn't list it. */
  notInHistory?: boolean;
  /** Internal id ("200015301126811"), for the order link. */
  walmartId: string;
  isInStore: boolean;
}

/* eslint-disable @typescript-eslint/no-explicit-any -- Walmart's JSON is untyped */
const num = (v: any): number => (typeof v === "number" && Number.isFinite(v) ? roundMoney(v) : 0);
/** The local calendar day of "2026-10-24T14:16:57-05:00" (the store's day, not UTC's). */
const dayOf = (v: any): string | null => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);
const parseMoney = (text: unknown): number | null => {
  const m = typeof text === "string" ? text.replace(/,/g, "").match(/-?\$?(\d+(?:\.\d+)?)/) : null;
  return m ? roundMoney(Number(m[1])) : null;
};

/** The orders on one purchase-history page (`purchaseHistory`, from either source). */
export function parseWalmartPurchaseHistory(purchaseHistory: any): WalmartListOrder[] {
  const orders: any[] = Array.isArray(purchaseHistory?.orders) ? purchaseHistory.orders : [];
  const out: WalmartListOrder[] = [];
  for (const o of orders) {
    const date = dayOf(o?.orderDate);
    if (!o?.id || !date) continue;
    out.push({
      id: String(o.id),
      displayId: String(o.displayId ?? o.id),
      isInStore: !!o.isInStore || o.type === "IN_STORE",
      date,
      orderTotal: num(o.priceDetails?.orderTotal?.value),
      tip: num(o.priceDetails?.driverTip?.value),
      paid: (Array.isArray(o.paymentMethods) ? o.paymentMethods : [])
        .flatMap((p: any) => (Array.isArray(p?.displayValues) ? p.displayValues : []))
        .map(parseMoney)
        .filter((n: number | null): n is number => n !== null && n > 0),
    });
  }
  return out;
}

/** "Refund issued on Oct 12" → that day, in the order's year (or the next, past December). */
function refundDay(message: unknown, orderDate: string): string | null {
  const m = typeof message === "string" ? message.match(/([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2})\b/) : null;
  if (!m) return null;
  const sameYear = parseAmazonDate(`${m[1]} ${m[2]}, ${orderDate.slice(0, 4)}`);
  if (!sameYear) return null;
  return sameYear < orderDate ? parseAmazonDate(`${m[1]} ${m[2]}, ${Number(orderDate.slice(0, 4)) + 1}`) : sameYear;
}

/**
 * An order's charge history (`getOrderLedger`): its final charges, tips and
 * refunds on every card. Temporary holds are skipped — they are
 * authorizations, never what the bank posts.
 */
export function parseWalmartLedger(ledger: any): WalmartLedgerLine[] {
  const out: WalmartLedgerLine[] = [];
  for (const pm of Array.isArray(ledger?.paymentMethodsLedgers) ? ledger.paymentMethodsLedgers : []) {
    const card = [pm?.cardName ?? pm?.cardType, pm?.description].filter(Boolean).join(" ");
    for (const t of Array.isArray(pm?.transactions) ? pm.transactions : []) {
      if (t?.chargeType !== "FINAL_CHARGES") continue;
      for (const line of Array.isArray(t.transactionLines) ? t.transactionLines : []) {
        const date = parseAmazonDate(String(line?.date ?? ""));
        if (!date) continue;
        for (const row of Array.isArray(line.rowLines) ? line.rowLines : []) {
          const text = Array.isArray(row?.displayValues) ? row.displayValues[0] : null;
          const value = parseMoney(text);
          if (value === null || value === 0) continue;
          const type = String(row?.lineType ?? "");
          const refund = /^\s*-/.test(String(text)) || /REFUND/.test(type);
          out.push({ date, kind: refund ? "refund" : /TIP/.test(type) ? "tip" : "order", amount: refund ? -value : value, card });
        }
      }
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * One order's details (`initialData.data.order`), or null when it isn't one;
 * `ledger` is its charge history when it was read. Unavailable items were
 * never charged and are left out.
 */
export function parseWalmartOrder(order: any, ledger?: any): WalmartOrder | null {
  const date = dayOf(order?.orderDate);
  if (!order?.id || !date) return null;
  const groups: any[] = Array.isArray(order.groups_2101) ? order.groups_2101 : [];
  const statusOf = new Map<string, { type: string; returnMessage: unknown }>();
  for (const g of groups)
    for (const c of Array.isArray(g?.categories) ? g.categories : [])
      for (const ref of Array.isArray(c?.items) ? c.items : [])
        statusOf.set(String(typeof ref === "object" && ref ? ref.id : ref), { type: String(c?.type ?? ""), returnMessage: c?.returnMessage });
  const items: RetailItem[] = [];
  const returnsByDay = new Map<string | null, number[]>();
  for (const i of groups.flatMap((g) => (Array.isArray(g?.items) ? g.items : []))) {
    const name = String(i?.productInfo?.name ?? "").trim();
    const status = statusOf.get(String(i?.id));
    if (!name || status?.type === "UNAVAILABLE") continue;
    if (status?.type === "RETURNED") {
      const day = refundDay(status.returnMessage, date);
      returnsByDay.set(day, [...(returnsByDay.get(day) ?? []), items.length]);
    }
    items.push({ name, price: num(i?.priceInfo?.linePrice?.value), quantity: typeof i?.quantity === "number" && i.quantity > 0 ? i.quantity : 1 });
  }
  const parsedLedger = ledger ? parseWalmartLedger(ledger) : [];
  const pd = order.priceDetails ?? {};
  return {
    id: String(order.id),
    displayId: String(order.displayId ?? order.id),
    isInStore: order.type === "IN_STORE",
    date,
    deliveryDate: dayOf(order.tippableGroup?.deliveryDate) ?? dayOf(groups.find((g) => g?.deliveryDate)?.deliveryDate),
    items,
    subtotal: num(pd.subTotal?.value),
    tax: num(pd.taxTotal?.value),
    grandTotal: num(pd.grandTotal?.value),
    tip: num(pd.driverTip?.value),
    returns: Array.from(returnsByDay, ([day, indexes]) => ({ date: day, indexes })),
    ledger: parsedLedger.length ? parsedLedger : null,
    refundTotal: Array.isArray(pd.refund) ? roundMoney(Math.abs(pd.refund.reduce((t: number, r: any) => t + num(r?.value), 0))) : 0,
  };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/** Every amount (in cents) a list order could have charged — which orders are worth opening. */
export function walmartListCents(o: WalmartListOrder): number[] {
  const amounts = [o.orderTotal, roundMoney(o.orderTotal - o.tip), o.tip, ...o.paid].filter((a) => a > 0);
  return Array.from(new Set(amounts.map((a) => Math.round(a * 100))));
}

/**
 * The ways one order may show up on a card statement, most likely first:
 * the order and its tip as two charges; the two as one charge; the amount the
 * payment line shows (when it's neither — substitutions, a combined charge).
 * Uses the order details when we have them, the list totals otherwise.
 */
export function walmartChargeSets(list: WalmartListOrder | null, order: WalmartOrder | null): ResolvedCharge<WalmartCharge>[][] {
  const base = order ?? list;
  if (!base) return [];
  if (order?.ledger) return [ledgerCharges(order)];
  const tip = order ? order.tip : (list?.tip ?? 0);
  const main = order ? order.grandTotal : roundMoney((list?.orderTotal ?? 0) - tip);
  const items = order?.items ?? [];
  const all = items.map((_, i) => i);
  const fallbackName = `Walmart order ${base.displayId}`;
  const covered: Record<string, string[]> = { order: ["o"], tip: ["t"], combined: ["o", "t"], paid: ["o", "t"] };
  const make = (kind: WalmartChargeKind, amount: number, date: string, lineItems: RetailItem[], indexes: number[], approximate: boolean, index = 0): ResolvedCharge<WalmartCharge> => ({
    charge: {
      key: `walmart:${base.id}:${kind}${index ? `:${index}` : ""}`,
      date,
      amount,
      orderIds: [base.displayId],
      refund: false,
      kind,
      covers: covered[kind].map((c) => `walmart:${base.id}:${c}`),
      walmartId: base.id,
      isInStore: base.isInStore,
    },
    items: lineItems,
    indexes,
    approximate,
    fallbackName,
  });

  const sets: ResolvedCharge<WalmartCharge>[][] = [];
  const tipDate = order?.deliveryDate ?? base.date;
  const tipItem: RetailItem = { name: DRIVER_TIP_LINE, price: tip, quantity: 1 };
  const first: ResolvedCharge<WalmartCharge>[] = [];
  if (main > 0) first.push(make("order", main, base.date, items, all, false));
  if (tip > 0) first.push(make("tip", tip, tipDate, [tipItem], [0], false));
  if (first.length) sets.push(first);
  const combined = roundMoney(main + tip);
  if (tip > 0 && main > 0) {
    const withTip = [...items, { ...tipItem, fixed: true }];
    sets.push([make("combined", combined, tipDate, withTip, withTip.map((_, i) => i), false)]);
  }
  const known = new Set([main, tip, combined].map((a) => Math.round(a * 100)));
  const paid = Array.from(new Set((list?.paid ?? []).map((a) => Math.round(a * 100)))).filter((c) => !known.has(c));
  if (paid.length) sets.push(paid.map((c, i) => make("paid", c / 100, base.date, items, all, items.length > 1, i + 1)));
  return sets;
}

/**
 * An order's charges from its charge history — exactly what the bank posts.
 * Items per charge: an order charge → every item; when the order was
 * charged in **pieces** they share a `group`, so the review shows one card
 * for the whole order and splits each piece in its proportions (the pieces
 * are captures against separate authorizations — "Items Edited" holds — and
 * don't correspond to items). A tip → the driver-tip line. A refund → the returned
 * items it paid back (`pairRefunds` over that day's returns), else one line.
 */
function ledgerCharges(order: WalmartOrder): ResolvedCharge<WalmartCharge>[] {
  const ledger: (WalmartLedgerLine & { missing?: true })[] = [...(order.ledger ?? [])];
  // A refund the charge history leaves out: the order's refund total minus the
  // refunds it lists, dated on the latest refund day no listed refund covers.
  const listedRefunds = roundMoney(ledger.filter((l) => l.kind === "refund").reduce((t, l) => t - l.amount, 0));
  const missing = roundMoney((order.refundTotal ?? 0) - listedRefunds);
  if (missing > 0.01) {
    const refundDays = new Set(ledger.filter((l) => l.kind === "refund").map((l) => l.date));
    const days = (order.returns ?? []).map((r) => r.date).filter((d): d is string => !!d).sort();
    const day = [...days].reverse().find((d) => !refundDays.has(d)) ?? days[days.length - 1] ?? order.date;
    ledger.push({ date: day, kind: "refund", amount: -missing, card: "", missing: true });
  }
  const all = order.items.map((_, i) => i);
  const orderLines = ledger.filter((l) => l.kind === "order");
  // Pieces are captures against separate authorizations, not items: review them as one order.
  const group = orderLines.length > 1 ? { key: `walmart:${order.id}:pieces`, total: roundMoney(orderLines.reduce((t, l) => t + l.amount, 0)) } : undefined;
  // Refunds pair with the items returned that day (or, with one return, its items).
  const refundPairs = new Map<number, { indexes: number[]; approximate: boolean }>();
  const ratio = order.subtotal > 0 ? (order.subtotal + order.tax) / order.subtotal : 1;
  for (const day of Array.from(new Set(ledger.filter((l) => l.kind === "refund").map((l) => l.date)))) {
    const lineIdx = ledger.flatMap((l, i) => (l.kind === "refund" && l.date === day ? [i] : []));
    const returns = order.returns ?? [];
    const returned = returns.find((r) => r.date === day) ?? (returns.length === 1 ? returns[0] : null);
    const pool = returned?.indexes ?? returns.flatMap((r) => r.indexes);
    if (!pool.length) continue;
    pairRefunds(order.items, pool, lineIdx.map((i) => ledger[i].amount), ratio).forEach((p, k) => refundPairs.set(lineIdx[k], p));
  }
  return ledger.map((line, i) => {
    let items = order.items;
    let indexes = all;
    let approximate = false;
    let fallbackName = `Walmart order ${order.displayId}`;
    if (line.kind === "order") {
      // every item (the defaults above); a pieced order is grouped below
    } else if (line.kind === "tip") {
      items = [{ name: DRIVER_TIP_LINE, price: line.amount, quantity: 1 }];
      indexes = [0];
    } else {
      ({ indexes, approximate } = refundPairs.get(i) ?? { indexes: [], approximate: false });
      fallbackName = `Walmart refund, order ${order.displayId}`;
    }
    const key = line.missing ? `walmart:${order.id}:refund-missing` : `walmart:${order.id}:ledger:${i}`;
    return {
      charge: {
        key,
        date: line.date,
        amount: line.amount,
        orderIds: [order.displayId],
        refund: line.kind === "refund",
        kind: line.kind,
        covers: [key],
        ...(line.missing ? { notInHistory: true } : {}),
        walmartId: order.id,
        isInStore: order.isInStore,
      },
      items,
      indexes,
      approximate,
      fallbackName,
      ...(line.kind === "order" && group ? { group } : {}),
    };
  });
}

/** Walmart's names on a bank statement: "WAL-MART #1234", "WALMART.COM", "WM SUPERCENTER #12". */
export function looksLikeWalmart(t: Pick<Transaction, "payee" | "importDescription">): boolean {
  return /wal-?\s?mart|\bwm supercenter\b|\bwm\.com\b|\bwmt\b/i.test(`${t.payee} ${t.importDescription ?? ""}`);
}

/**
 * The Walmart review. Each order's readings (`walmartChargeSets`) are tried in
 * order against the transactions still unclaimed; a reading is only tried
 * when nothing it covers has matched yet (so a matched order blocks its
 * "order + tip as one" reading, while an unmatched tip can still be found on
 * its own). Then the **subset pass**: a bank row can be several of one
 * order's charges posted together (seen live: three pieces + the tip as one
 * $80.25 row, or one piece + the tip) — any two or more unmatched charges of
 * one order (refunds never) whose cents add up to a leftover row become one
 * card. Charges nothing matched are listed (a tip may simply not have posted).
 */
export function buildWalmartReview(
  lists: WalmartListOrder[],
  orders: WalmartOrder[],
  candidates: Transaction[],
  memory: ItemCategory[],
  validCategoryIds: Set<string>,
  /** Itemized purchases (`purchasedItems`), so a refund defaults to its item's category. */
  purchases?: PurchaseIndex
): Review<WalmartCharge> {
  const orderById = new Map(orders.map((o) => [o.id, o] as const));
  const ids = Array.from(new Set([...lists.map((l) => l.id), ...orders.map((o) => o.id)]));
  const listById = new Map(lists.map((l) => [l.id, l] as const));
  const setsById = new Map(ids.map((id) => [id, walmartChargeSets(listById.get(id) ?? null, orderById.get(id) ?? null)] as const));
  const looksLike = (t: Transaction) => looksLikeWalmart(t);
  const options = { window: WALMART_POST_WINDOW, purchases };

  const cards: ReviewCard<WalmartCharge>[] = [];
  const usedCovers = new Set<string>();
  const claim = (newCards: ReviewCard<WalmartCharge>[]) => {
    for (const card of newCards) for (const part of card.parts) part.charge.covers.forEach((c) => usedCovers.add(c));
    const taken = new Set(newCards.flatMap((c) => c.parts.map((p) => p.transaction.id)));
    cards.push(...newCards);
    remaining = remaining.filter((t) => !taken.has(t.id));
  };
  const free = (c: WalmartCharge) => c.covers.every((k) => !usedCovers.has(k));

  let remaining = candidates.filter((t) => looksLikeWalmart(t));
  const depth = Math.max(0, ...Array.from(setsById.values()).map((s) => s.length));
  for (let level = 0; level < depth; level++) {
    const resolved = ids.flatMap((id) => setsById.get(id)![level] ?? []).filter((r) => free(r.charge));
    if (resolved.length) claim(buildRetailReview(resolved, remaining, memory, validCategoryIds, looksLike, options).cards);
  }

  // Subset pass: several of one order's charges as one bank row.
  for (const pair of subsetMatches(orders, remaining, free)) {
    if (!remaining.some((t) => t.id === pair.transaction.id) || !pair.charges.every((c) => free(c.charge))) continue;
    claim(buildRetailReview([combineLines(pair.order, pair.charges)], [pair.transaction], memory, validCategoryIds, looksLike, options).cards);
  }

  const unmatchedCharges = ids.flatMap((id) => (setsById.get(id)![0] ?? []).map((r) => r.charge)).filter(free);
  cards.sort((a, b) => b.transaction.date.localeCompare(a.transaction.date) || a.charge.key.localeCompare(b.charge.key));

  // Leftover Walmart transactions only within the span the orders cover.
  const allCharges = ids.flatMap((id) => (setsById.get(id)![0] ?? []).map((r) => r.charge));
  const dates = allCharges.map((c) => c.date).sort();
  const from = dates.length ? addDays(dates[0], -WALMART_POST_WINDOW.before) : "9999";
  const to = dates.length ? addDays(dates[dates.length - 1], WALMART_POST_WINDOW.after) : "0000";
  return {
    cards,
    unmatchedCharges,
    unmatchedTransactions: remaining.filter((t) => t.date >= from && t.date <= to),
  };
}

/** At most this many of an order's charges are combined (2^10 subsets). */
const SUBSET_MAX_LINES = 10;

/**
 * Leftover bank rows that equal two or more unmatched charges of one order
 * (charges and tips only — never refunds), within the posting window of the
 * latest of them. Best pairs first: closest date, then the larger subset.
 */
function subsetMatches(
  orders: WalmartOrder[],
  transactions: Transaction[],
  free: (c: WalmartCharge) => boolean
): { order: WalmartOrder; transaction: Transaction; charges: ResolvedCharge<WalmartCharge>[]; distance: number }[] {
  const found: { order: WalmartOrder; transaction: Transaction; charges: ResolvedCharge<WalmartCharge>[]; distance: number }[] = [];
  const outflows = transactions.filter((t) => t.amount < 0);
  if (!outflows.length) return found;
  const day = (d: string) => Math.round(Date.parse(`${d}T00:00:00Z`) / 86_400_000);
  for (const order of orders) {
    if (!order.ledger) continue;
    const lines = ledgerCharges(order).filter((r) => !r.charge.refund && free(r.charge)).slice(0, SUBSET_MAX_LINES);
    if (lines.length < 2) continue;
    for (let mask = 1; mask < 1 << lines.length; mask++) {
      const picked = lines.filter((_, i) => mask & (1 << i));
      if (picked.length < 2) continue;
      const cents = picked.reduce((t, r) => t + Math.round(r.charge.amount * 100), 0);
      const latest = picked.map((r) => r.charge.date).sort()[picked.length - 1];
      for (const t of outflows) {
        if (Math.round(-t.amount * 100) !== cents) continue;
        const offset = day(t.date) - day(latest);
        if (offset < -WALMART_POST_WINDOW.before || offset > WALMART_POST_WINDOW.after) continue;
        found.push({ order, transaction: t, charges: picked, distance: Math.abs(offset) });
      }
    }
  }
  return found.sort(
    (a, b) => a.distance - b.distance || b.charges.length - a.charges.length || a.transaction.id.localeCompare(b.transaction.id)
  );
}

/**
 * One charge standing for several of an order's charges posted as one row:
 * the order's items share its non-tip part, and a tip in it is a fixed
 * Driver tip line.
 */
function combineLines(order: WalmartOrder, charges: ResolvedCharge<WalmartCharge>[]): ResolvedCharge<WalmartCharge> {
  const tip = roundMoney(charges.filter((r) => r.charge.kind === "tip").reduce((t, r) => t + r.charge.amount, 0));
  const items: RetailItem[] = [...order.items, ...(tip > 0 ? [{ name: DRIVER_TIP_LINE, price: tip, quantity: 1, fixed: true }] : [])];
  const dates = charges.map((r) => r.charge.date).sort();
  return {
    charge: {
      key: `walmart:${order.id}:lines:${charges.map((r) => r.charge.key.split(":").pop()).join("+")}`,
      date: dates[dates.length - 1],
      amount: roundMoney(charges.reduce((t, r) => t + r.charge.amount, 0)),
      orderIds: [order.displayId],
      refund: false,
      kind: "lines",
      covers: charges.flatMap((r) => r.charge.covers),
      walmartId: order.id,
      isInStore: order.isInStore,
    },
    items,
    indexes: items.map((_, i) => i),
    approximate: false,
    fallbackName: `Walmart order ${order.displayId}`,
  };
}

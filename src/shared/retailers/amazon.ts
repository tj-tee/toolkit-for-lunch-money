// Amazon: reading its charges and invoices, and working out which items each
// card charge paid for. Pure — the fetch route and the tests feed it text/JSON.
//
// What Amazon shows (probed live, October 2026):
// - **Charges** — Your Payments › Transactions (`/cpe/yourpayments/transactions`):
//   one entry per card charge or refund with its date, descriptor ("AMZN Mktp
//   US", "Audible"…), payment method, order number(s), signed amount and
//   Charged/Refunded. The first page is HTML rows; later pages come from a JSON
//   API (`…/get-transactions`) with the same fields.
// - **Items** — the printable invoice (`/gp/css/summary/print.html?orderID=`):
//   "Order placed <date>  Order # <id>", a summary (subtotal, shipping,
//   coupons, tax, gift card, rewards points, Grand Total, Refund Total) and one
//   block per item: title, "Sold by: …", then its price.
// - Amazon charges per **shipment**, but the invoice doesn't say which items
//   shipped together — `assignChargeItems` works it out from the amounts.

import { roundMoney } from "../money";
import type { OrderCharge } from "./retail-review";

export interface AmazonCharge extends OrderCharge {
  /** The statement descriptor ("AMZN Mktp US", "Audible", …) — also what the bank shows. */
  descriptor: string;
  /** Card name as Amazon shows it ("Discover it®"). */
  method: string;
  last4: string | null;
}

export type { RetailItem as AmazonItem } from "./retail-review";
import type { RetailItem as AmazonItem } from "./retail-review";

export interface AmazonOrder {
  orderId: string;
  /** `YYYY-MM-DD` */
  date: string;
  subtotal: number;
  tax: number;
  grandTotal: number;
  items: AmazonItem[];
  /** Items under a "Return complete" / "Refund issued" heading (indexes into `items`). */
  returnedIndexes: number[];
}

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};

const RETURN_HEADING = /^(Return complete|Refund issued|Refunded|Return started|Return in progress|Return received)\b/i;
const SHIPMENT_HEADING = /^(Delivered|Arriving|Shipped|Not yet shipped|Out for delivery|Preparing for shipment|Delivery attempted)\b/i;

/** "Oct 20, 2026" / "October 20, 2026" → "2026-10-20" (null when unreadable). */
export function parseAmazonDate(text: string): string | null {
  const m = text.trim().match(/^([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),\s*(\d{4})/);
  if (!m) return null;
  const month = MONTHS[m[1].toLowerCase()];
  if (!month) return null;
  return `${m[3]}-${String(month).padStart(2, "0")}-${m[2].padStart(2, "0")}`;
}

/** "-$1,796.60" → -1796.6 (null when unreadable). */
export function parseMoneyText(text: string): number | null {
  const m = text.trim().match(/^([+-])?\s*\$([\d,]+(?:\.\d{1,2})?)$/);
  if (!m) return null;
  const n = Number(m[2].replace(/,/g, ""));
  return roundMoney(m[1] === "-" ? -n : n);
}

const ORDER_ID = /\b(\d{3}-\d{7}-\d{7})\b/g;

/** One entry of the get-transactions JSON, as far as we read it. */
export interface AmazonApiEntry {
  formattedAmount?: string;
  formattedDate?: string;
  orderData?: { orderDisplayString?: string }[];
  statementDescriptor?: string;
  statusInfo?: { label?: string };
  paymentMethodDisplayStringData?: {
    paymentMethodName?: string;
    paymentMethodNumber?: { lastDigits?: string };
  };
}

/**
 * Build a charge from its parts. Only **card** charges reach a bank, so
 * gift-card and rewards-points entries (no card digits) are dropped, as are
 * entries without an Amazon order number (Whole Foods in-store, etc.).
 * `amount` follows `RetailCharge`: positive = money out, a refund is negative.
 */
function makeCharge(parts: {
  date: string | null;
  formattedAmount: string;
  orderText: string;
  descriptor: string;
  method: string;
  last4: string | null;
}): AmazonCharge | null {
  const signed = parseMoneyText(parts.formattedAmount);
  const orderIds = Array.from(parts.orderText.matchAll(ORDER_ID), (m) => m[1]);
  if (!parts.date || signed === null || !parts.last4 || orderIds.length === 0) return null;
  return {
    key: `${orderIds.join("+")}|${parts.date}|${signed}`,
    date: parts.date,
    amount: roundMoney(-signed),
    orderIds,
    descriptor: parts.descriptor.trim(),
    method: parts.method.trim(),
    last4: parts.last4,
    refund: signed > 0,
  };
}

/** Charges from get-transactions API entries. */
export function parseAmazonApiEntries(entries: AmazonApiEntry[]): AmazonCharge[] {
  const out: AmazonCharge[] = [];
  for (const e of entries) {
    const c = makeCharge({
      date: parseAmazonDate(e.formattedDate ?? ""),
      formattedAmount: e.formattedAmount ?? "",
      orderText: (e.orderData ?? []).map((o) => o.orderDisplayString ?? "").join(" "),
      descriptor: e.statementDescriptor ?? "",
      method: e.paymentMethodDisplayStringData?.paymentMethodName ?? "",
      last4: e.paymentMethodDisplayStringData?.paymentMethodNumber?.lastDigits ?? null,
    });
    if (c) out.push(c);
  }
  return out;
}

/**
 * Charges from the transactions page's HTML rows (the first page isn't in the
 * API). Each row's text is:
 *   "Oct 20, 2026·AMZN Mktp US" / "Discover it®••••0968" / "Order #…" / "-$55.95" / "Charged"
 */
export function parseAmazonChargeRows(rows: string[]): AmazonCharge[] {
  const out: AmazonCharge[] = [];
  for (const row of rows) {
    const lines = row.split("\n").map((l) => l.trim()).filter(Boolean);
    const [datePart, descriptor = ""] = (lines[0] ?? "").split("·");
    const methodLine = lines.find((l, i) => i > 0 && !/^Order #/.test(l) && !/^[+-]?\$/.test(l)) ?? "";
    const card = methodLine.match(/^(.*?)\s*[•*]{2,}\s*(\d{3,4})$/);
    const c = makeCharge({
      date: parseAmazonDate(datePart ?? ""),
      formattedAmount: lines.find((l) => /^[+-]\$[\d,.]+$/.test(l)) ?? "",
      orderText: lines.filter((l) => /^Order #/.test(l)).join(" "),
      descriptor,
      method: card ? card[1] : methodLine,
      last4: card ? card[2] : null,
    });
    if (c) out.push(c);
  }
  return out;
}

/**
 * Give every charge a unique key. Amazon can list two genuinely identical
 * charges (same order, date and amount); the second becomes `key#2`.
 */
function dedupeCharges(charges: AmazonCharge[]): AmazonCharge[] {
  const counts = new Map<string, number>();
  const out: AmazonCharge[] = [];
  for (const c of charges) {
    const n = (counts.get(c.key) ?? 0) + 1;
    counts.set(c.key, n);
    out.push(n === 1 ? c : { ...c, key: `${c.key}#${n}` });
  }
  return out;
}

/** Merge batches (HTML rows, API pages): per key, keep the larger batch's count. */
export function mergeChargeBatches(batches: AmazonCharge[][]): AmazonCharge[] {
  const best = new Map<string, AmazonCharge[]>();
  for (const batch of batches) {
    const byKey = new Map<string, AmazonCharge[]>();
    for (const c of batch) {
      const list = byKey.get(c.key);
      if (list) list.push(c);
      else byKey.set(c.key, [c]);
    }
    for (const [key, list] of Array.from(byKey)) {
      if ((best.get(key)?.length ?? 0) < list.length) best.set(key, list);
    }
  }
  return dedupeCharges(Array.from(best.values()).flat()).sort(
    (a, b) => b.date.localeCompare(a.date) || a.key.localeCompare(b.key)
  );
}

const SUMMARY_LABELS: Record<string, keyof Pick<AmazonOrder, "subtotal" | "tax" | "grandTotal">> = {
  "item(s) subtotal:": "subtotal",
  "estimated tax to be collected:": "tax",
  "tax:": "tax",
  "grand total:": "grandTotal",
};

/**
 * Parse a printable invoice's text. Returns null when it isn't an invoice
 * (a sign-in page, an error page, a redirect).
 */
export function parseAmazonInvoice(text: string): AmazonOrder | null {
  const head = text.match(/Order placed\s+([A-Za-z]+\s+\d{1,2},\s*\d{4})\s+Order\s*#\s*(\d{3}-\d{7}-\d{7})/);
  if (!head) return null;
  const date = parseAmazonDate(head[1]);
  if (!date) return null;
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);

  const order: AmazonOrder = { orderId: head[2], date, subtotal: 0, tax: 0, grandTotal: 0, items: [], returnedIndexes: [] };
  for (let i = 0; i < lines.length - 1; i++) {
    const field = SUMMARY_LABELS[lines[i].toLowerCase()];
    if (!field) continue;
    const value = parseMoneyText(lines[i + 1]);
    if (value !== null) order[field] = value;
  }

  // Items: the title is the line just before "Sold by:"; the price is the first
  // money line after it. An optional "Qty: N" / "N of:" marker gives quantity.
  // Each shipment's items follow its status heading: "Delivered …" for a kept
  // shipment, "Return complete" / "Refund issued" / "Return started" for a
  // returned one.
  let returning = false;
  for (let i = 1; i < lines.length; i++) {
    if (RETURN_HEADING.test(lines[i])) returning = true;
    else if (SHIPMENT_HEADING.test(lines[i])) returning = false;
    if (!/^Sold by:/i.test(lines[i])) continue;
    let name = lines[i - 1];
    let quantity = 1;
    const ofMatch = name.match(/^(\d+)\s+of:\s*(.+)$/i);
    if (ofMatch) {
      quantity = Number(ofMatch[1]);
      name = ofMatch[2];
    }
    let price: number | null = null;
    for (let j = i + 1; j < Math.min(lines.length, i + 8); j++) {
      const q = lines[j].match(/^Qty:?\s*(\d+)$/i);
      if (q) quantity = Number(q[1]);
      if (/^Sold by:/i.test(lines[j])) break;
      const money = parseMoneyText(lines[j]);
      if (money !== null) {
        price = money;
        break;
      }
    }
    if (price !== null && name) {
      if (returning) order.returnedIndexes.push(order.items.length);
      order.items.push({ name, price, quantity });
    }
  }
  return order;
}

export interface ChargeItems {
  /** Indexes into `order.items` (or the merged item list for multi-order charges). */
  itemIndexes: number[];
  /** True when the amounts didn't settle which items a charge covered. */
  approximate: boolean;
}

/**
 * Which items each **purchase** charge of an order paid for. One charge: all
 * of them. Several (one per shipment): the split where every charge equals
 * its items' prices plus a plausible tax/discount, and the charges' ratios
 * stay closest to the order's overall ratio — e.g. $36.98 untaxed + $150.48
 * = $139.98 + tax, never the other way round. When no clean split exists (or
 * an order is too large to search), every charge gets every item, flagged
 * approximate, and the user adjusts.
 */
export function assignChargeItems(itemPrices: number[], chargeAmounts: number[]): ChargeItems[] {
  const n = itemPrices.length;
  const k = chargeAmounts.length;
  const all = (approximate: boolean) => chargeAmounts.map(() => ({ itemIndexes: itemPrices.map((_, i) => i), approximate }));
  if (k <= 1 || n === 0) return all(false);
  if (n < k || n > 14) return all(true);

  const priceSum = itemPrices.reduce((s, p) => s + p, 0);
  const chargeSum = chargeAmounts.reduce((s, c) => s + c, 0);
  const overall = priceSum > 0 ? chargeSum / priceSum : 1;

  // Every non-empty subset's price total, by bitmask.
  const subsetSum = new Array<number>(1 << n).fill(0);
  for (let mask = 1; mask < 1 << n; mask++) {
    const low = mask & -mask;
    subsetSum[mask] = subsetSum[mask ^ low] + itemPrices[31 - Math.clz32(low)];
  }
  // A charge can cover a subset when charge ÷ prices is a plausible tax/discount.
  const viable = chargeAmounts.map((charge) => {
    const out: { mask: number; cost: number }[] = [];
    for (let mask = 1; mask < 1 << n; mask++) {
      const sum = subsetSum[mask];
      if (sum <= 0) continue;
      const ratio = charge / sum;
      if (ratio < 0.5 || ratio > 1.2) continue;
      out.push({ mask, cost: Math.abs(ratio - overall) });
    }
    return out.sort((a, b) => a.cost - b.cost);
  });

  const full = (1 << n) - 1;
  let best: { cost: number; masks: number[] } | null = null;
  const search = (ci: number, used: number, cost: number, masks: number[]) => {
    if (best && cost >= best.cost) return;
    if (ci === k) {
      if (used === full) best = { cost, masks: [...masks] };
      return;
    }
    for (const v of viable[ci]) {
      if (v.mask & used) continue;
      masks.push(v.mask);
      search(ci + 1, used | v.mask, cost + v.cost, masks);
      masks.pop();
    }
  };
  search(0, 0, 0, []);
  const found = best as { cost: number; masks: number[] } | null;
  if (!found) return all(true);
  return found.masks.map((mask) => ({
    itemIndexes: itemPrices.map((_, i) => i).filter((i) => mask & (1 << i)),
    approximate: false,
  }));
}

export { chargeLines } from "./retail-review";

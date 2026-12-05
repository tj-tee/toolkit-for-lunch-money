// The review cards the itemizer shows, for any retailer: one card per bank
// transaction that matched a retailer charge, listing the items that charge
// paid for — each with its share of the charge and a default category. Each
// retailer resolves "which items did this charge pay for" its own way
// (`amazon-review.ts`, `walmart.ts`); this file does the rest. Pure.

import { normalizeItemName, type ItemCategory, type Transaction } from "../model";
import { roundMoney } from "../money";
import { allocateCharge } from "./allocate";
import { matchCharges, type RetailCharge } from "./match";

export interface RetailItem {
  name: string;
  /** Line total (unit price × quantity), before tax. */
  price: number;
  quantity: number;
  /**
   * Carries exactly `price` instead of a proportional share (a driver tip
   * charged with the order: no tax or fees belong on it).
   */
  fixed?: boolean;
}

export interface OrderCharge extends RetailCharge {
  /** Order numbers (as the retailer displays them) this charge covers. */
  orderIds: string[];
  refund: boolean;
}

/** A charge with the items it paid for already worked out. */
export interface ResolvedCharge<C extends OrderCharge = OrderCharge> {
  charge: C;
  items: RetailItem[];
  /** Indexes into `items` this charge covers. */
  indexes: number[];
  /** The retailer's data didn't settle which items — the user should check. */
  approximate: boolean;
  /** The single line used when there are no items ("Amazon order 113-…"). */
  fallbackName: string;
  /**
   * Set when this charge is one **piece** of an order charged in pieces that
   * don't correspond to items (Walmart captures an order against several
   * authorizations): every piece with the same `key` is reviewed as one card
   * whose lines are the order's items over `total` (the whole order), and
   * each piece is split in those proportions.
   */
  group?: { key: string; total: number };
}

export interface ReviewLine {
  name: string;
  /** Share of the transaction, in the transaction's own sign. */
  amount: number;
  /**
   * Default pick: for a refund, the category this item got when its purchase
   * was itemized; else item memory, else the transaction's current category,
   * else none.
   */
  categoryId: string | null;
  /** A refund line paired with its purchase: the purchase's date. */
  pairedWith?: string;
}

/** Order + item → the category its purchase was itemized to (`purchasedItems`). */
export type PurchaseIndex = Map<string, { categoryId: string | null; date: string }>;

const purchaseKey = (orderId: string, lineName: string) => `${orderId}|${itemMemoryKey(lineName)}`;

/**
 * Every itemized purchase's item lines, by order and item — what a refund of
 * that item should default to. Refund transactions (inflows) are skipped, and
 * the earliest purchase of an item wins.
 */
export function purchasedItems(transactions: Transaction[]): PurchaseIndex {
  const index: PurchaseIndex = new Map();
  const sorted = transactions.filter((t) => t.itemization && t.amount < 0).sort((a, b) => a.date.localeCompare(b.date));
  for (const t of sorted) {
    for (const orderId of t.itemization!.orderIds)
      for (const line of t.itemization!.lines) {
        const key = purchaseKey(orderId, line.name);
        if (!index.has(key)) index.set(key, { categoryId: line.categoryId, date: t.date });
      }
  }
  return index;
}

/** The purchase a refund line pairs with: the same item in one of the charge's orders. */
export function pairedPurchase(index: PurchaseIndex, orderIds: string[], lineName: string) {
  for (const orderId of orderIds) {
    const hit = index.get(purchaseKey(orderId, lineName));
    if (hit) return hit;
  }
  return undefined;
}

/**
 * Which returned items each refund paid back. `pool` is the returned items
 * (indexes into `items`), `ratio` the order's total ÷ subtotal (its tax).
 * First, a refund equal to exactly one returned item's price (taxed or not)
 * is that item. Then the leftovers: one refund → every returned item left;
 * one item left → every refund left is that item (a refund in parts); both
 * several → every leftover item each, flagged. With no returned items known,
 * the pool is every item and an unpaired refund is flagged.
 */
export function pairRefunds(items: RetailItem[], pool: number[], refunds: number[], ratio: number): { indexes: number[]; approximate: boolean }[] {
  const known = pool.length > 0;
  const left = new Set(known ? pool : items.map((_, i) => i));
  const out: ({ indexes: number[]; approximate: boolean } | null)[] = refunds.map((amount) => {
    const r = Math.abs(amount);
    const fits = Array.from(left).filter((i) => Math.abs(items[i].price * ratio - r) <= 0.05 || Math.abs(items[i].price - r) <= 0.01);
    if (fits.length !== 1) return null;
    left.delete(fits[0]);
    return { indexes: fits, approximate: false };
  });
  const rest = Array.from(left);
  const open = out.filter((o) => o === null).length;
  return out.map((o) => {
    if (o) return o;
    if (!known) return { indexes: rest, approximate: rest.length > 1 };
    if (open === 1 || rest.length <= 1) return { indexes: rest, approximate: false };
    return { indexes: rest, approximate: true };
  });
}

export interface ReviewCard<C extends OrderCharge = OrderCharge> {
  /** The card's transaction — for a pieced order, its largest matched piece. */
  transaction: Transaction;
  charge: C;
  /**
   * Every bank transaction this card applies to: just this one, or each
   * matched piece of an order charged in pieces (largest first).
   */
  parts: { transaction: Transaction; charge: C }[];
  /** A pieced order: its whole total, matched or not (the lines add up to this). */
  groupTotal?: number;
  lines: ReviewLine[];
  approximate: boolean;
  refund: boolean;
}

export interface Review<C extends OrderCharge = OrderCharge> {
  cards: ReviewCard<C>[];
  /** Charges with no transaction (not imported yet, pending, or another card). */
  unmatchedCharges: C[];
  /** Retailer-looking transactions in the window that matched no charge. */
  unmatchedTransactions: Transaction[];
}

/**
 * The item lines for one charge: its items, each carrying its proportional
 * share of the charge (`allocateCharge`), so the lines sum to the charge
 * exactly. A `fixed` item takes exactly its price and the rest is shared
 * among the others. No readable items → a single line named `fallbackName`.
 */
export function chargeLines(items: RetailItem[], itemIndexes: number[], chargeMagnitude: number, fallbackName: string): { name: string; share: number }[] {
  const picked = itemIndexes.map((i) => items[i]).filter(Boolean);
  if (picked.length === 0) return [{ name: fallbackName, share: roundMoney(chargeMagnitude) }];
  const fixedTotal = picked.reduce((s, it) => s + (it.fixed ? it.price : 0), 0);
  const shared = picked.filter((it) => !it.fixed);
  const shares = allocateCharge(shared.map((it) => it.price), roundMoney(chargeMagnitude - fixedTotal));
  let next = 0;
  return picked.map((it) => ({
    name: it.quantity > 1 && Number.isInteger(it.quantity) ? `${it.name} (×${it.quantity})` : it.name,
    share: it.fixed ? roundMoney(it.price) : shares[next++],
  }));
}

/** The name item memory keys on — without the "(×2)" the lines add. */
export function itemMemoryKey(lineName: string): string {
  return normalizeItemName(lineName.replace(/ \(×\d+\)$/, ""));
}

/**
 * One part's share of a card's lines: the lines (which add up to the card's
 * whole order) scaled to `partAmount`, to the cent — so a pieced order's
 * categories land on every piece in the same proportions. In the part's sign.
 */
export function partLines<L extends { amount: number }>(lines: L[], partAmount: number): L[] {
  const shares = allocateCharge(lines.map((l) => Math.abs(l.amount)), Math.abs(partAmount));
  const sign = partAmount < 0 ? -1 : 1;
  return lines.map((l, i) => ({ ...l, amount: roundMoney(sign * shares[i]) }));
}

/**
 * Build the review: match the charges to `candidates` (`matchCharges` with
 * `looksLike` and `window`), then give each matched transaction its lines in
 * the transaction's sign, with default categories from item memory (ignoring
 * categories that are no longer selectable), else the transaction's own.
 */
export function buildRetailReview<C extends OrderCharge>(
  resolved: ResolvedCharge<C>[],
  candidates: Transaction[],
  memory: ItemCategory[],
  validCategoryIds: Set<string>,
  looksLike: (t: Transaction, charge: C) => boolean,
  options: { window?: { before: number; after: number }; purchases?: PurchaseIndex } = {}
): Review<C> {
  const { window, purchases } = options;
  const byKey = new Map(resolved.map((r) => [r.charge.key, r] as const));
  const memoryById = new Map(memory.map((m) => [m.id, m.categoryId] as const));
  const matched = matchCharges(resolved.map((r) => r.charge), candidates, looksLike, window);

  // Pieces of one order become one card; everything else is a card of its own.
  const units: { charge: C; transaction: Transaction; parts: { transaction: Transaction; charge: C }[]; total: number; grouped: boolean }[] = [];
  const unitByGroup = new Map<string, (typeof units)[number]>();
  for (const m of matched.matched) {
    const group = byKey.get(m.charge.key)!.group;
    const existing = group ? unitByGroup.get(group.key) : undefined;
    if (existing) {
      existing.parts.push(m);
      continue;
    }
    const unit = { ...m, parts: [m], total: group ? group.total : Math.abs(m.charge.amount), grouped: !!group };
    units.push(unit);
    if (group) unitByGroup.set(group.key, unit);
  }

  const cards: ReviewCard<C>[] = [];
  for (const unit of units) {
    unit.parts.sort((a, b) => Math.abs(b.transaction.amount) - Math.abs(a.transaction.amount) || a.transaction.id.localeCompare(b.transaction.id));
    const { charge, transaction } = unit.grouped ? unit.parts[0] : unit;
    const r = byKey.get(charge.key)!;
    const sign = transaction.amount < 0 ? -1 : 1;
    const lines = chargeLines(r.items, r.indexes, unit.total, r.fallbackName).map((l): ReviewLine => {
      // A refund — or a later piece of an order already itemized — follows the purchase.
      const bought = purchases ? pairedPurchase(purchases, charge.orderIds, l.name) : undefined;
      const remembered = memoryById.get(itemMemoryKey(l.name));
      const current = transaction.categoryId;
      const valid = (id: string | null | undefined): id is string => !!id && validCategoryIds.has(id);
      return {
        name: l.name,
        amount: roundMoney(sign * l.share),
        categoryId: valid(bought?.categoryId) ? bought!.categoryId : valid(remembered) ? remembered : valid(current) ? current : null,
        ...(bought && charge.refund ? { pairedWith: bought.date } : {}),
      };
    });
    cards.push({
      transaction,
      charge,
      parts: unit.parts,
      ...(unit.grouped ? { groupTotal: unit.total } : {}),
      lines,
      approximate: r.approximate,
      refund: charge.refund,
    });
  }
  return { cards, unmatchedCharges: matched.unmatchedCharges, unmatchedTransactions: matched.unmatchedTransactions };
}

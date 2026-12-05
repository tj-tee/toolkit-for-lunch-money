// Amazon's half of the review: which items each Amazon charge paid for.
// The matching, line shares and default categories are retailer-agnostic
// (`retail-review.ts`). Pure.

import type { ItemCategory, Transaction } from "../model";
import { assignChargeItems, type AmazonCharge, type AmazonOrder } from "./amazon";
import { looksLikeAmazon } from "./match";
import { buildRetailReview, pairRefunds, type PurchaseIndex, type ResolvedCharge, type Review } from "./retail-review";

export type { Review, ReviewCard, ReviewLine } from "./retail-review";

/**
 * Does `t` look like it came from this charge's merchant? Amazon's own names,
 * or the charge's descriptor ("Audible", "Blink") — those post under their own
 * names, not Amazon's.
 */
function looksLikeCharge(t: Transaction, charge: AmazonCharge): boolean {
  if (looksLikeAmazon(t)) return true;
  const word = charge.descriptor.toLowerCase().match(/[a-z]{4,}/)?.[0];
  return !!word && `${t.payee} ${t.importDescription ?? ""}`.toLowerCase().includes(word);
}

/**
 * Which items each charge covers. Purchases: decided per order across *all*
 * its charges (a shipment's charge is only identifiable against its siblings)
 * by `assignChargeItems`. A charge covering several orders: every item of
 * every order. Refunds: per order, `pairRefunds` against the items the
 * invoice marks returned (every item when it marks none).
 */
export function resolveAmazonCharges(charges: AmazonCharge[], orders: AmazonOrder[]): ResolvedCharge<AmazonCharge>[] {
  const orderById = new Map(orders.map((o) => [o.orderId, o] as const));
  const known = new Map<string, Omit<ResolvedCharge<AmazonCharge>, "charge" | "fallbackName">>();

  const purchasesByOrder = new Map<string, AmazonCharge[]>();
  for (const c of charges) {
    if (c.refund || c.orderIds.length !== 1) continue;
    const list = purchasesByOrder.get(c.orderIds[0]);
    if (list) list.push(c);
    else purchasesByOrder.set(c.orderIds[0], [c]);
  }
  for (const [orderId, list] of Array.from(purchasesByOrder)) {
    const order = orderById.get(orderId);
    if (!order) continue;
    const assigned = assignChargeItems(order.items.map((i) => i.price), list.map((c) => c.amount));
    list.forEach((c, i) => known.set(c.key, { items: order.items, indexes: assigned[i].itemIndexes, approximate: assigned[i].approximate }));
  }

  // Refunds: paired, per order, with the items the invoice marks returned.
  const refundsByOrder = new Map<string, AmazonCharge[]>();
  for (const c of charges) {
    if (!c.refund || c.orderIds.length !== 1) continue;
    refundsByOrder.set(c.orderIds[0], [...(refundsByOrder.get(c.orderIds[0]) ?? []), c]);
  }
  for (const [orderId, list] of Array.from(refundsByOrder)) {
    const order = orderById.get(orderId);
    if (!order) continue;
    const ratio = order.subtotal > 0 ? order.grandTotal / order.subtotal : 1;
    pairRefunds(order.items, order.returnedIndexes ?? [], list.map((c) => c.amount), ratio).forEach((p, i) =>
      known.set(list[i].key, { items: order.items, indexes: p.indexes, approximate: p.approximate })
    );
  }

  return charges.map((c) => {
    const fallbackName = c.refund ? `Amazon refund, order ${c.orderIds.join(", ")}` : `Amazon order ${c.orderIds.join(", ")}`;
    const k = known.get(c.key);
    if (k) return { charge: c, fallbackName, ...k };
    const items = c.orderIds.flatMap((id) => orderById.get(id)?.items ?? []);
    return { charge: c, fallbackName, items, indexes: items.map((_, i) => i), approximate: c.refund && items.length > 1 };
  });
}

/** The Amazon review: resolve each charge's items, then the shared review. */
export function buildAmazonReview(
  charges: AmazonCharge[],
  orders: AmazonOrder[],
  candidates: Transaction[],
  memory: ItemCategory[],
  validCategoryIds: Set<string>,
  /** Itemized purchases (`purchasedItems`), so a refund defaults to its item's category. */
  purchases?: PurchaseIndex
): Review<AmazonCharge> {
  return buildRetailReview(resolveAmazonCharges(charges, orders), candidates, memory, validCategoryIds, looksLikeCharge, { purchases });
}

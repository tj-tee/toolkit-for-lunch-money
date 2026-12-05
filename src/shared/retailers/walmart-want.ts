// Which Walmart orders are worth opening, out of the purchase-history list.
// Lifted unchanged from Farlo's `walmart-capture.ts` (it was inline there) so
// the extension's reader and the tests share it. Pure.

import { addDays } from "../money";
import { walmartListCents, WALMART_POST_WINDOW, type WalmartListOrder } from "./walmart";

/** How long after an order its refund may post. */
export const REFUND_LOOKBACK_DAYS = 30;

/**
 * An order is opened when one of its possible charge amounts is a wanted
 * transaction's amount, or (online orders only, since they can be charged in
 * pieces the list doesn't show) a wanted purchase falls in its posting window,
 * or a wanted refund falls within `REFUND_LOOKBACK_DAYS` after it.
 */
export function wantedWalmartOrders(
  lists: WalmartListOrder[],
  want: { cents: number[]; dates: string[]; refundDates: string[] }
): WalmartListOrder[] {
  const cents = new Set(want.cents);
  const near = (o: WalmartListOrder) =>
    want.dates.some((d) => d >= addDays(o.date, -WALMART_POST_WINDOW.before) && d <= addDays(o.date, WALMART_POST_WINDOW.after)) ||
    want.refundDates.some((d) => d >= o.date && d <= addDays(o.date, REFUND_LOOKBACK_DAYS));
  return lists.filter((o) => walmartListCents(o).some((c) => cents.has(c)) || (!o.isInStore && near(o)));
}

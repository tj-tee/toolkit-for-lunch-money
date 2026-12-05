// Messages between the side panel and the retailer readers (content scripts
// on amazon.com / walmart.com, running in the user's own signed-in tabs).

import type { AmazonCharge, AmazonOrder } from "./retailers/amazon";
import type { WalmartListOrder, WalmartOrder } from "./retailers/walmart";

export type ReaderRequest =
  | {
      type: "amazon:read";
      /** `YYYY-MM-DD`: read charges back to this date. */
      from: string;
      /** Magnitudes (cents) of the bank transactions to itemize; only those orders' invoices are opened. */
      wantCents: number[];
    }
  | {
      type: "walmart:read";
      from: string;
      wantCents: number[];
      /** Dates of the wanted purchases (an order charged in pieces can't be picked by amount). */
      wantDates: string[];
      /** Dates of wanted refunds (a refund posts days or weeks after its order). */
      wantRefundDates: string[];
    };

export interface ReaderProgress {
  type: "reader:progress";
  retailer: "amazon" | "walmart";
  detail: string;
}

export type ReaderFailure = { ok: false; error: string; signedOut?: boolean };

export type AmazonReadResult =
  | {
      ok: true;
      charges: AmazonCharge[];
      orders: AmazonOrder[];
      invoiceFailures: string[];
      /** The oldest charge the page has loaded. */
      oldest: string | null;
      /** True when `oldest` is still newer than `from`: scroll the Amazon tab to load older charges, then read again. */
      needsScroll: boolean;
    }
  | ReaderFailure;

export type WalmartReadResult =
  | {
      ok: true;
      lists: WalmartListOrder[];
      orders: WalmartOrder[];
      detailFailures: string[];
      oldest: string | null;
    }
  | ReaderFailure;

/** Posted from the page's main world (where the site's own requests run) to the reader. */
export interface PageCapture {
  source: "toolkit-lm-capture";
  kind: "amazon-transactions" | "walmart-purchase-history";
  payload: unknown;
}

export const CAPTURE_SOURCE = "toolkit-lm-capture" as const;

// Walmart reader: a content script on walmart.com/orders, in the user's own
// signed-in tab. Replaces Farlo's Puppeteer capture (`walmart-capture.ts`);
// the parsing is the same pure code.
//
// 1. Purchase history: page one is `__NEXT_DATA__` from a same-origin fetch of
//    /orders. Later pages load only through the page's "Next page" button
//    (URL parameters don't page); we click it and `hook.ts` captures each
//    `PurchaseHistoryV3` response.
// 2. Order details: each wanted order's page, fetched same-origin, read from
//    its server-rendered `__NEXT_DATA__`, one at a time with a pause.
//
// Not yet ported: the per-order "Charge history" panel (`getOrderLedger`),
// which needs a click on each order page. Without it the pure code falls back
// to the derived readings (order + tip, combined, payment line), exactly as
// Farlo does for in-store orders. Orders charged in several pieces therefore
// may not match until that is added.

import { parseWalmartOrder, parseWalmartPurchaseHistory, type WalmartListOrder, type WalmartOrder } from "../shared/retailers/walmart";
import { wantedWalmartOrders } from "../shared/retailers/walmart-want";
import { CAPTURE_SOURCE, type PageCapture, type ReaderRequest, type WalmartReadResult } from "../shared/messages";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const isSignIn = (url: string) => /\/account\/login|\/account\/signin|identity\.walmart/.test(url);
const detailPath = (o: WalmartListOrder) => (o.isInStore ? `/orders/${o.id}?groupId=0&storePurchase=true` : `/orders/${o.id}`);

class SignedOut extends Error {}

const capturedPages: unknown[] = [];
window.addEventListener("message", (e: MessageEvent<PageCapture>) => {
  if (e.source !== window || e.data?.source !== CAPTURE_SOURCE || e.data.kind !== "walmart-purchase-history") return;
  if (e.data.payload) capturedPages.push(e.data.payload);
});

const progress = (detail: string) =>
  chrome.runtime.sendMessage({ type: "reader:progress", retailer: "walmart", detail }).catch(() => {});

/** A same-origin page's `__NEXT_DATA__` page props. */
async function fetchPageProps(path: string): Promise<any> {
  const res = await fetch(path, { credentials: "include" });
  if (isSignIn(res.url)) throw new SignedOut();
  const doc = new DOMParser().parseFromString(await res.text(), "text/html");
  const json = doc.querySelector("script#__NEXT_DATA__")?.textContent;
  if (!json) return null;
  try {
    return JSON.parse(json)?.props?.pageProps ?? null;
  } catch {
    return null;
  }
}

async function read(request: Extract<ReaderRequest, { type: "walmart:read" }>): Promise<WalmartReadResult> {
  if (isSignIn(location.href)) throw new SignedOut();
  progress("Reading purchase history…");
  const first = (await fetchPageProps("/orders"))?.phRedesignInitialData?.data?.purchaseHistory;
  if (!first) throw new SignedOut();
  const pages: unknown[] = [first];
  const listed = () => [...pages, ...capturedPages].flatMap((p) => parseWalmartPurchaseHistory(p));
  const oldestOf = () => {
    const dates = listed().map((o) => o.date);
    return dates.length ? dates.reduce((a, b) => (a < b ? a : b)) : null;
  };

  // Older pages: click "Next page" on this tab (it must be the order list).
  if (location.pathname.replace(/\/$/, "") === "/orders") {
    for (let i = 0; i < 30; i++) {
      const oldest = oldestOf();
      if (oldest !== null && oldest < request.from) break;
      const next = document.querySelector<HTMLButtonElement>('button[aria-label="Next page"]:not([disabled])');
      if (!next) break;
      const before = capturedPages.length;
      next.scrollIntoView({ block: "center" });
      next.click();
      for (let w = 0; w < 20 && capturedPages.length === before; w++) await sleep(250);
      if (capturedPages.length === before) break;
      progress(`Reading orders, back to ${oldestOf() ?? "—"}…`);
      await sleep(1200);
    }
  }

  const byId = new Map<string, WalmartListOrder>();
  for (const o of listed()) if (o.date >= request.from && !byId.has(o.id)) byId.set(o.id, o);
  const lists = Array.from(byId.values());

  const wanted = wantedWalmartOrders(lists, { cents: request.wantCents, dates: request.wantDates, refundDates: request.wantRefundDates });
  const orders: WalmartOrder[] = [];
  const detailFailures: string[] = [];
  for (let i = 0; i < wanted.length; i++) {
    const o = wanted[i];
    progress(`Reading order ${i + 1} of ${wanted.length}…`);
    try {
      const order = parseWalmartOrder((await fetchPageProps(detailPath(o)))?.initialData?.data?.order);
      if (order) orders.push(order);
      else detailFailures.push(o.displayId);
    } catch (e) {
      if (e instanceof SignedOut) throw e;
      detailFailures.push(o.displayId);
    }
    await sleep(1500);
  }
  return { ok: true, lists, orders, detailFailures, oldest: oldestOf() };
}

chrome.runtime.onMessage.addListener((message: ReaderRequest, _sender, sendResponse) => {
  if (message?.type !== "walmart:read") return;
  read(message)
    .then(sendResponse)
    .catch((e) =>
      sendResponse(
        e instanceof SignedOut
          ? { ok: false, signedOut: true, error: "Walmart isn't signed in. Sign in on the Walmart tab, then read again." }
          : { ok: false, error: e instanceof Error ? e.message : "The Walmart read failed." }
      )
    );
  return true; // async response
});

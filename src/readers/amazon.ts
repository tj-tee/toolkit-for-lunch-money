// Amazon reader: a content script on Your Payments › Transactions, in the
// user's own signed-in tab. Replaces Farlo's Puppeteer capture
// (`amazon-capture.ts`); the parsing is the same pure code.
//
// 1. Charges: the first ~20 are rows on the page. Older ones load as JSON only
//    when the list is scrolled with a real mouse wheel; `hook.ts` captures
//    those responses whenever they load. We nudge the page, and when that
//    isn't enough the side panel asks the user to scroll the tab and read again
//    (captures accumulate for as long as the tab is open).
// 2. Invoices: each wanted order's printable invoice, loaded in a hidden
//    same-origin iframe so `innerText` reads exactly as Farlo's parser expects,
//    one at a time with a pause, like a person clicking through.

import {
  mergeChargeBatches,
  parseAmazonApiEntries,
  parseAmazonChargeRows,
  parseAmazonInvoice,
  type AmazonApiEntry,
  type AmazonOrder,
} from "../shared/retailers/amazon";
import { CAPTURE_SOURCE, type AmazonReadResult, type PageCapture, type ReaderRequest } from "../shared/messages";

const invoiceUrl = (orderId: string) => `https://www.amazon.com/gp/css/summary/print.html?orderID=${orderId}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const isSignIn = (url: string) => /\/ap\/signin|\/ap\/mfa|\/ap\/cvf/.test(url);

class SignedOut extends Error {}

const apiPages: AmazonApiEntry[][] = [];
window.addEventListener("message", (e: MessageEvent<PageCapture>) => {
  if (e.source !== window || e.data?.source !== CAPTURE_SOURCE || e.data.kind !== "amazon-transactions") return;
  if (Array.isArray(e.data.payload)) apiPages.push(e.data.payload as AmazonApiEntry[]);
});

const progress = (detail: string) =>
  chrome.runtime.sendMessage({ type: "reader:progress", retailer: "amazon", detail }).catch(() => {});

function readCharges() {
  const rows = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="transaction-link"]'), (e) => e.innerText);
  return mergeChargeBatches([parseAmazonChargeRows(rows), ...apiPages.map((p) => parseAmazonApiEntries(p))]);
}

const oldestOf = (charges: { date: string }[]) =>
  charges.length ? charges.map((c) => c.date).reduce((a, b) => (a < b ? a : b)) : null;

/** Try to make the page load older charges. Best effort: a synthetic wheel may be ignored. */
async function nudgeOlder(from: string): Promise<void> {
  let quiet = 0;
  for (let i = 0; i < 20 && quiet < 3; i++) {
    const oldest = oldestOf(readCharges());
    if (oldest !== null && oldest < from) return;
    const before = apiPages.length;
    window.scrollTo(0, document.documentElement.scrollHeight);
    document.dispatchEvent(new WheelEvent("wheel", { deltaY: 3000, bubbles: true }));
    await sleep(1300);
    quiet = apiPages.length > before ? 0 : quiet + 1;
    progress(`Reading charges, back to ${oldestOf(readCharges()) ?? "—"}…`);
  }
}

/** One invoice's text, from a hidden same-origin iframe. */
function readInvoice(orderId: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const frame = document.createElement("iframe");
    // Off-screen but rendered: `innerText` skips anything not rendered.
    frame.style.cssText = "position:fixed;left:-10000px;top:0;width:1000px;height:1200px;opacity:0;pointer-events:none;border:0";
    const done = (fn: () => void) => {
      clearInterval(poll);
      clearTimeout(timeout);
      frame.remove();
      fn();
    };
    const poll = setInterval(() => {
      try {
        const doc = frame.contentDocument;
        const href = frame.contentWindow?.location.href ?? "";
        if (isSignIn(href)) return done(() => reject(new SignedOut()));
        const text = doc?.body?.innerText ?? "";
        if (!/Order placed/.test(text)) return;
        const end = text.indexOf("Back to top");
        done(() => resolve(text.slice(Math.max(0, text.indexOf("Order Summary")), end < 0 ? undefined : end)));
      } catch {
        /* not loaded yet (or cross-origin redirect): keep waiting */
      }
    }, 250);
    const timeout = setTimeout(() => done(() => reject(new Error("timeout"))), 15_000);
    frame.src = invoiceUrl(orderId);
    document.body.appendChild(frame);
  });
}

const BLOCK = /^(ADDRESS|ARTICLE|ASIDE|BLOCKQUOTE|BR|DD|DIV|DL|DT|FIELDSET|FIGURE|FOOTER|FORM|H[1-6]|HEADER|HR|LI|MAIN|NAV|OL|P|PRE|SECTION|TABLE|TBODY|TD|TH|THEAD|TR|UL)$/;

/**
 * Fallback when the iframe can't load (e.g. a frame-blocking header): fetch the
 * invoice and approximate `innerText`, with a line break around every block
 * element. The parser trims lines and drops blank ones, so extra breaks are harmless.
 */
async function fetchInvoiceText(orderId: string): Promise<string> {
  const res = await fetch(invoiceUrl(orderId), { credentials: "include" });
  if (isSignIn(res.url)) throw new SignedOut();
  const doc = new DOMParser().parseFromString(await res.text(), "text/html");
  doc.querySelectorAll("script, style, noscript").forEach((e) => e.remove());
  const out: string[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      out.push((node.textContent ?? "").replace(/\s+/g, " "));
      return;
    }
    const block = node.nodeType === Node.ELEMENT_NODE && BLOCK.test((node as Element).tagName);
    if (block) out.push("\n");
    node.childNodes.forEach(walk);
    if (block) out.push("\n");
  };
  if (doc.body) walk(doc.body);
  const text = out.join("");
  const end = text.indexOf("Back to top");
  return text.slice(Math.max(0, text.indexOf("Order Summary")), end < 0 ? undefined : end);
}

/** Iframe first (exact `innerText`); after one iframe timeout, fetch for the rest of the session. */
let useFetch = false;
async function invoiceText(orderId: string): Promise<string> {
  if (!useFetch) {
    try {
      return await readInvoice(orderId);
    } catch (e) {
      if (e instanceof SignedOut) throw e;
      useFetch = true;
    }
  }
  return fetchInvoiceText(orderId);
}

async function read(request: Extract<ReaderRequest, { type: "amazon:read" }>): Promise<AmazonReadResult> {
  if (isSignIn(location.href)) throw new SignedOut();
  progress("Reading charges…");
  for (let i = 0; i < 40 && !document.querySelector('[data-testid="transaction-link"]'); i++) await sleep(250);
  if (!document.querySelector('[data-testid="transaction-link"]') && apiPages.length === 0) {
    return { ok: false, error: "No charges on this page. Is this the Your Payments › Transactions page, and are you signed in?" };
  }
  await nudgeOlder(request.from);
  const all = readCharges();
  const oldest = oldestOf(all);
  const charges = all.filter((c) => c.date >= request.from);

  const want = new Set(request.wantCents);
  const orderIds = Array.from(
    new Set(charges.filter((c) => want.has(Math.round(Math.abs(c.amount) * 100))).flatMap((c) => c.orderIds))
  );
  const orders: AmazonOrder[] = [];
  const invoiceFailures: string[] = [];
  for (let i = 0; i < orderIds.length; i++) {
    progress(`Reading order ${i + 1} of ${orderIds.length}…`);
    try {
      const order = parseAmazonInvoice(await invoiceText(orderIds[i]));
      if (order) orders.push(order);
      else invoiceFailures.push(orderIds[i]);
    } catch (e) {
      if (e instanceof SignedOut) throw e;
      invoiceFailures.push(orderIds[i]);
    }
    await sleep(800);
  }
  return { ok: true, charges, orders, invoiceFailures, oldest, needsScroll: oldest === null || oldest >= request.from };
}

chrome.runtime.onMessage.addListener((message: ReaderRequest, _sender, sendResponse) => {
  if (message?.type !== "amazon:read") return;
  read(message)
    .then(sendResponse)
    .catch((e) =>
      sendResponse(
        e instanceof SignedOut
          ? { ok: false, signedOut: true, error: "Amazon isn't signed in. Sign in on the Amazon tab, then read again." }
          : { ok: false, error: e instanceof Error ? e.message : "The Amazon read failed." }
      )
    );
  return true; // async response
});

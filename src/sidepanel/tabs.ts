// Finding (or opening) the retailer tab the reader runs in, and asking it to read.

import type { AmazonReadResult, ReaderRequest, WalmartReadResult } from "../shared/messages";

const SITES = {
  amazon: {
    pattern: "https://www.amazon.com/cpe/yourpayments/*",
    url: "https://www.amazon.com/cpe/yourpayments/transactions",
    isTarget: (u: URL) => u.pathname.startsWith("/cpe/yourpayments/transactions"),
  },
  walmart: {
    pattern: "https://www.walmart.com/orders*",
    url: "https://www.walmart.com/orders",
    // The order list itself: "Next page" lives there, not on an order's page.
    isTarget: (u: URL) => u.pathname.replace(/\/$/, "") === "/orders",
  },
} as const;

export type Retailer = keyof typeof SITES;

function waitForLoad(tabId: number): Promise<void> {
  return new Promise((resolve) => {
    const listener = (id: number, info: { status?: string }) => {
      if (id === tabId && info.status === "complete") {
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }
    };
    chrome.tabs.onUpdated.addListener(listener);
    chrome.tabs.get(tabId).then((t) => {
      if (t.status === "complete") {
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }
    });
  });
}

/** The user's open tab on the right page, else a new background tab on it. */
export async function retailerTab(retailer: Retailer): Promise<number> {
  const site = SITES[retailer];
  const tabs = await chrome.tabs.query({ url: site.pattern });
  const open = tabs.find((t) => t.id != null && t.url && site.isTarget(new URL(t.url)));
  if (open?.id != null) return open.id;
  const tab = await chrome.tabs.create({ url: site.url, active: false });
  await waitForLoad(tab.id!);
  return tab.id!;
}

export async function showRetailerTab(retailer: Retailer): Promise<void> {
  const id = await retailerTab(retailer);
  const tab = await chrome.tabs.update(id, { active: true });
  if (tab?.windowId != null) await chrome.windows.update(tab.windowId, { focused: true });
}

export async function readRetailer(request: Extract<ReaderRequest, { type: "amazon:read" }>): Promise<AmazonReadResult>;
export async function readRetailer(request: Extract<ReaderRequest, { type: "walmart:read" }>): Promise<WalmartReadResult>;
export async function readRetailer(request: ReaderRequest): Promise<AmazonReadResult | WalmartReadResult> {
  const retailer: Retailer = request.type === "amazon:read" ? "amazon" : "walmart";
  const tabId = await retailerTab(retailer);
  try {
    return await chrome.tabs.sendMessage(tabId, request);
  } catch {
    // The tab was open before the extension loaded (no reader in it yet).
    await chrome.tabs.reload(tabId);
    await waitForLoad(tabId);
    try {
      return await chrome.tabs.sendMessage(tabId, request);
    } catch {
      const name = retailer === "amazon" ? "Amazon" : "Walmart";
      return { ok: false, error: `Couldn't reach the ${name} tab. Reload it and read again.` };
    }
  }
}

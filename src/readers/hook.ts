// Runs in the page's MAIN world at document_start on the Amazon payments page
// and Walmart's order history, where the sites' own requests run. It watches
// for the two JSON responses the parsers need and posts a copy to the reader
// (the isolated content script). It reads nothing else and changes nothing:
// each wrapped call returns the site's original response untouched.
//
// - Amazon: `…/get-transactions` (older card charges, loaded on scroll)
// - Walmart: `PurchaseHistoryV3` (later pages of order history, loaded by "Next page")
//
// No imports: the main world has no extension APIs, and this must stay tiny.

export {};

(() => {
  const SOURCE = "toolkit-lm-capture";
  type Rule = { test: RegExp; kind: string; pick: (json: any) => unknown };
  const rules: Rule[] = location.hostname.endsWith("amazon.com")
    ? [{ test: /\/get-transactions/, kind: "amazon-transactions", pick: (j) => j?.displayResponse?.transactionsList }]
    : [{ test: /PurchaseHistoryV3/, kind: "walmart-purchase-history", pick: (j) => j?.data?.purchaseHistory }];

  const deliver = (url: string, text: string) => {
    const rule = rules.find((r) => r.test.test(url));
    if (!rule) return;
    try {
      const payload = rule.pick(JSON.parse(text));
      if (payload) window.postMessage({ source: SOURCE, kind: rule.kind, payload }, location.origin);
    } catch {
      /* not JSON: ignore */
    }
  };

  const originalFetch = window.fetch;
  window.fetch = async function (this: unknown, ...args: Parameters<typeof fetch>) {
    const response = await originalFetch.apply(this, args);
    try {
      const url = typeof args[0] === "string" ? args[0] : args[0] instanceof URL ? args[0].href : (args[0] as Request).url;
      if (rules.some((r) => r.test.test(url))) response.clone().text().then((t) => deliver(url, t), () => {});
    } catch {
      /* never break the site */
    }
    return response;
  };

  const originalOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, method: string, url: string | URL, ...rest: any[]) {
    const href = String(url);
    if (rules.some((r) => r.test.test(href))) {
      this.addEventListener("load", () => {
        try {
          if (this.responseType === "" || this.responseType === "text") deliver(href, this.responseText);
          else if (this.responseType === "json") deliver(href, JSON.stringify(this.response));
        } catch {
          /* never break the site */
        }
      });
    }
    return (originalOpen as any).call(this, method, url, ...rest);
  } as typeof XMLHttpRequest.prototype.open;
})();

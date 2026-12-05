/* eslint-disable */
// Which Walmart orders the reader opens: by amount, or (online only) by date.
import { wantedWalmartOrders } from "../src/shared/retailers/walmart-want";
import type { WalmartListOrder } from "../src/shared/retailers/walmart";

let failures = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) {
    failures++;
    console.log(`FAIL ${name}\n  actual   ${JSON.stringify(actual)}\n  expected ${JSON.stringify(expected)}`);
  } else console.log(`ok   ${name}`);
}

const order = (id: string, date: string, orderTotal: number, over: Partial<WalmartListOrder> = {}): WalmartListOrder => ({
  id, displayId: id, isInStore: false, date, orderTotal, tip: 0, paid: [], ...over,
});
const lists = [
  order("online", "2026-10-01", 50),
  order("tipped", "2026-10-02", 60, { tip: 5 }),
  order("store", "2026-10-03", 20, { isInStore: true }),
  order("old", "2026-08-01", 99),
];
const ids = (want: { cents: number[]; dates: string[]; refundDates: string[] }) => wantedWalmartOrders(lists, want).map((o) => o.id);

check("by exact amount", ids({ cents: [5000], dates: [], refundDates: [] }), ["online"]);
check("the order without its tip, and the tip alone", [ids({ cents: [5500], dates: [], refundDates: [] }), ids({ cents: [500], dates: [], refundDates: [] })], [["tipped"], ["tipped"]]);
check("online orders near a wanted date (charged in pieces)", ids({ cents: [], dates: ["2026-10-05"], refundDates: [] }), ["online", "tipped"]);
check("in-store orders are never opened by date", ids({ cents: [], dates: ["2026-10-04"], refundDates: [] }).includes("store"), false);
check("a refund looks back 30 days", ids({ cents: [], dates: [], refundDates: ["2026-08-25"] }), ["old"]);
check("nothing wanted, nothing opened", ids({ cents: [], dates: [], refundDates: [] }), []);

console.log(failures ? `walmart-want: ${failures} FAILED` : "walmart-want: all checks passed");
process.exit(failures ? 1 : 0);

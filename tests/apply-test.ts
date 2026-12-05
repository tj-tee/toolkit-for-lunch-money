/* eslint-disable */
// Applying review cards to Lunch Money (with a fake client): which calls go
// out, in what order, and what gets recorded for refunds and undo.
import { applyCard, undoRecord, type WriteClient } from "../src/sidepanel/apply";
import type { ReviewCard } from "../src/shared/retailers/retail-review";
import type { Transaction } from "../src/shared/model";

let failures = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) {
    failures++;
    console.log(`FAIL ${name}\n  actual   ${JSON.stringify(actual)}\n  expected ${JSON.stringify(expected)}`);
  } else console.log(`ok   ${name}`);
}

function fake(failOn?: string): { client: WriteClient; calls: unknown[] } {
  const calls: unknown[] = [];
  const client: WriteClient = {
    async updateTransaction(id, body) {
      calls.push(["update", id, body]);
      if (failOn === "update") throw new Error("nope");
      return { id } as any;
    },
    async splitTransaction(id, children) {
      calls.push(["split", id, children.map((c) => [c.amount, c.category_id])]);
      if (failOn === "split") throw new Error("Sum of split transactions do not add up");
      return { id } as any;
    },
    async unsplitTransaction(id) {
      calls.push(["unsplit", id]);
    },
  };
  return { client, calls };
}

const txn = (id: string, amount: number, memo = ""): Transaction => ({ id, date: "2026-10-20", amount, payee: "Amazon", categoryId: "7", memo });
const card = (parts: Transaction[], lines: { name: string; amount: number }[], groupTotal?: number): ReviewCard => ({
  transaction: parts[0],
  charge: { key: "k", date: "2026-10-19", amount: -parts[0].amount, orderIds: ["113-1"], refund: false },
  parts: parts.map((t) => ({ transaction: t, charge: { key: "k", date: "2026-10-19", amount: -t.amount, orderIds: ["113-1"], refund: false } })),
  ...(groupTotal ? { groupTotal } : {}),
  lines: lines.map((l) => ({ ...l, categoryId: null })),
  approximate: false,
  refund: false,
});

(async () => {
  // Two categories → notes on the parent, then the split.
  {
    const { client, calls } = fake();
    const c = card([txn("100", -30)], [{ name: "Dog Bed", amount: -20 }, { name: "Paper Towels", amount: -10 }]);
    const r = await applyCard(client, c, ["10", "20"], "Amazon 113-1: Dog Bed, Paper Towels", "amazon", "Amazon 113-1");
    check("split: notes first, then the split in LM sign", calls, [
      ["update", 100, { notes: "Amazon 113-1: Dog Bed, Paper Towels" }],
      ["split", 100, [["20.00", 10], ["10.00", 20]]],
    ]);
    check("split: recorded for undo and refunds", [r.records[0].split, r.records[0].before, r.records[0].itemization.orderIds], [true, { categoryId: "7", memo: "" }, ["113-1"]]);
    check("split: item memory taught", r.memory.map((m) => [m.id, m.categoryId]), [["dog bed", "10"], ["paper towels", "20"]]);
  }

  // One category, memo unchanged → just the category.
  {
    const { client, calls } = fake();
    const c = card([txn("101", -30, "mine")], [{ name: "A", amount: -20 }, { name: "B", amount: -10 }]);
    await applyCard(client, c, ["10", "10"], "mine", "amazon", "Amazon 113-1");
    check("one category: a single update, the user's memo kept", calls, [["update", 101, { category_id: 10 }]]);
  }

  // A Walmart order charged in two pieces: each piece split in the order's proportions.
  {
    const { client, calls } = fake();
    const c = card([txn("200", -75, "x"), txn("201", -25, "x")], [{ name: "Groceries", amount: -60 }, { name: "Lamp", amount: -40 }], 100);
    const r = await applyCard(client, c, ["1", "2"], "x", "walmart", "Walmart 2000");
    check("pieces: each piece split 60/40 of its own amount", calls, [
      ["split", 200, [["45.00", 1], ["30.00", 2]]],
      ["split", 201, [["15.00", 1], ["10.00", 2]]],
    ]);
    check("pieces: one record per piece", r.records.map((x) => x.id), ["200", "201"]);
  }

  // A failure part-way keeps what was written.
  {
    const { client, calls } = fake("split");
    const c = card([txn("300", -30)], [{ name: "A", amount: -20 }, { name: "B", amount: -10 }]);
    let partial: any = null;
    try {
      await applyCard(client, c, ["1", "2"], "m", "amazon", "Amazon 1");
    } catch (e: any) {
      partial = e.partial;
    }
    check("failure: the error carries what was already written (nothing here)", partial?.records?.length, 0);
    check("failure: the memo written before a failed split is put back", calls[calls.length - 1], ["update", 300, { notes: null }]);
  }

  // Undo: unsplit, then restore category and memo.
  {
    const { client, calls } = fake();
    await undoRecord(client, { id: "100", date: "2026-10-20", amount: -30, itemization: { retailer: "amazon", orderIds: [], lines: [] }, before: { categoryId: "7", memo: "" }, split: true });
    check("undo: unsplit then restore", calls, [["unsplit", 100], ["update", 100, { category_id: 7, notes: null }]]);
  }

  console.log(failures ? `apply: ${failures} FAILED` : "apply: all checks passed");
  process.exit(failures ? 1 : 0);
})();

/* eslint-disable */
// The Lunch Money client against Lunch Money's public mock server
// (https://mock.lunchmoney.dev/v2, any 11+ character token, canned data).
// Network, so opt-in: `LM_MOCK=1 npm test`. Without it the suite is skipped.
import { LmClient } from "../src/shared/lunchmoney/api";
import { notItemizableReason, toTransaction } from "../src/shared/lunchmoney/adapt";

if (!process.env.LM_MOCK) {
  console.log("skip: set LM_MOCK=1 to run against mock.lunchmoney.dev");
  process.exit(0);
}

let failures = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) {
    failures++;
    console.log(`FAIL ${name}\n  actual   ${JSON.stringify(actual)}\n  expected ${JSON.stringify(expected)}`);
  } else console.log(`ok   ${name}`);
}

const lm = new LmClient("mock-token-for-tests", "https://mock.lunchmoney.dev/v2");

(async () => {
  const me = await lm.me();
  check("me: has a primary currency", typeof me.primary_currency, "string");

  const cats = await lm.categories();
  check("categories: flattened list with groups and children", cats.some((c) => c.is_group) && cats.some((c) => c.group_id != null), true);

  // The mock's canned rows are dated near "now", so ask for a wide window.
  const txns = await lm.transactions("2020-01-01", "2030-12-31");
  check("transactions: rows come back", txns.length > 0, true);
  const t = toTransaction(txns[0]);
  check("transactions: adapt to the module shape", [typeof t.id, typeof t.amount, /^\d{4}-\d{2}-\d{2}$/.test(t.date)], ["string", "number", true]);
  console.log(`     (${txns.length} rows, ${txns.filter((r) => notItemizableReason(r) === null).length} itemizable)`);

  // The spec's own example: split the 88.45 transaction into 44.23 + 44.22.
  const parent = await lm.splitTransaction(2112150650, [
    { amount: "44.23", category_id: null, notes: "first" },
    { amount: "44.22", category_id: null, notes: "second" },
  ]);
  check("split: returns the parent with its children", [parent.is_split_parent, parent.children?.length], [true, 2]);

  let refused = "";
  try {
    await lm.splitTransaction(2112150650, [
      { amount: "1.50", category_id: null },
      { amount: "1.50", category_id: null },
    ]);
  } catch (e) {
    refused = (e as Error).message;
  }
  check("split: bad math is refused with a readable message", refused.length > 0, true);
  console.log(`     (message: ${refused})`);

  // Update a row the mock really has (the spec example's account isn't in the mock).
  const target = txns.find((r) => notItemizableReason(r) === null && r.category_id != null)!;
  const updated = await lm.updateTransaction(target.id, { category_id: target.category_id!, notes: "itemized" });
  check("update: returns the transaction", updated.id, target.id);

  await lm.unsplitTransaction(2112140459);
  check("unsplit: no content, no error", true, true);

  console.log(failures ? `lm-mock: ${failures} FAILED` : "lm-mock: all checks passed");
  process.exit(failures ? 1 : 0);
})().catch((e) => {
  console.log(`FAIL lm-mock: ${e?.message ?? e}`);
  process.exit(1);
});

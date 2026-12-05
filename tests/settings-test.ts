/* eslint-disable */
// Feature settings: merging stored settings with the code's definitions must
// be idempotent, because `getFeatures` writes to chrome.storage.sync only when
// the merge changes something. It used to write on every call (every DOM
// mutation on Lunch Money), which runs into sync storage's write quota.
import { mergeWithDefaults } from "../src/utils/settings";
import { allFeatures } from "../src/content/features/features";

let failures = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) {
    failures++;
    console.log(`FAIL ${name}\n  actual   ${JSON.stringify(actual)}\n  expected ${JSON.stringify(expected)}`);
  } else console.log(`ok   ${name}`);
}

const first = mergeWithDefaults({});
check("empty storage gets every feature", Object.keys(first).sort(), allFeatures.map((f) => f.id).sort());
check("every feature starts at its default", Object.values(first).map((f) => f.enabled), allFeatures.map((f) => f.default));
check("merging again changes nothing (so nothing is written)", JSON.stringify(mergeWithDefaults(first)) === JSON.stringify(first), true);

const changed = JSON.parse(JSON.stringify(first));
changed.assignRemainingBalance.enabled = false;
const remerged = mergeWithDefaults(changed);
check("a saved toggle survives", remerged.assignRemainingBalance.enabled, false);
check("and is still idempotent", JSON.stringify(mergeWithDefaults(remerged)) === JSON.stringify(remerged), true);

// What an older version left in storage: old names, a removed option, a removed feature.
const old = {
  assignRemainingBalance: {
    id: "assignRemainingBalance", name: "Assign Remaining Balance To Split", description: "old", section: "Transactions",
    enabled: false, default: true,
    options: [{ id: "currency", name: "Default Currency", description: "", default: "USD", value: "EUR", type: "select" }],
  },
  someRemovedFeature: { id: "someRemovedFeature", name: "Gone", description: "", section: "General", enabled: true, default: true },
} as any;
const upgraded = mergeWithDefaults(old);
check("names come from the code, the choice from storage", [upgraded.assignRemainingBalance.name, upgraded.assignRemainingBalance.enabled], ["Split helper", false]);
check("a removed option is dropped", "options" in upgraded.assignRemainingBalance, false);
check("a removed feature is dropped", "someRemovedFeature" in upgraded, false);

console.log(failures ? `settings: ${failures} FAILED` : "settings: all checks passed");
process.exit(failures ? 1 : 0);

// Applying a review card to Lunch Money, and undoing it. No UI and no
// storage: the caller saves what this returns.
//
// Mirrors Farlo's `retail-dialog.tsx` apply: every bank transaction the card
// covers (one, or each piece of a Walmart order charged in pieces) gets the
// card's lines, scaled to its own amount for a pieced order, planned by
// `planItemize` and written by `planLmWrite`.

import type { ItemCategory } from "../shared/model";
import type { ItemizedLine } from "../shared/retailers/itemize";
import { planItemize } from "../shared/retailers/itemize";
import { partLines, type ReviewCard } from "../shared/retailers/retail-review";
import { planLmWrite } from "../shared/lunchmoney/adapt";
import type { LmClient } from "../shared/lunchmoney/api";
import type { ItemizedRecord } from "../shared/storage";

export type WriteClient = Pick<LmClient, "updateTransaction" | "splitTransaction" | "unsplitTransaction">;

export interface ApplyResult {
  records: ItemizedRecord[];
  memory: ItemCategory[];
}

/**
 * Write one card. `picks` is the chosen category per line (null = none),
 * `memo` the memo to write (planItemize leaves it alone when unchanged).
 * Throws on the first Lunch Money error; transactions written before it stay
 * written and are in the error's `partial` records so the caller can save them.
 */
export async function applyCard(
  client: WriteClient,
  card: ReviewCard,
  picks: (string | null)[],
  memo: string,
  retailer: "amazon" | "walmart",
  label: string
): Promise<ApplyResult> {
  const picked: ItemizedLine[] = card.lines.map((l, i) => ({ name: l.name, amount: l.amount, categoryId: picks[i] ?? null }));
  const records: ItemizedRecord[] = [];
  const memory: ItemCategory[] = [];
  for (const part of card.parts) {
    const txn = part.transaction;
    const lines = card.groupTotal ? partLines(picked, txn.amount) : picked;
    const plan = planItemize(txn, lines, label, retailer, memo);
    const write = planLmWrite(txn, lines, plan, card.refund);
    try {
      if (write.kind === "update") {
        await client.updateTransaction(write.id, write.body);
      } else if (write.kind === "split") {
        // The parent can't be edited once split, so its memo goes first.
        if (write.parentNotes !== null) await client.updateTransaction(write.id, { notes: write.parentNotes });
        try {
          await client.splitTransaction(write.id, write.children);
        } catch (e) {
          // Don't leave the memo changed on a transaction that wasn't split.
          if (write.parentNotes !== null) await client.updateTransaction(write.id, { notes: txn.memo || null }).catch(() => {});
          throw e;
        }
      }
    } catch (e) {
      throw Object.assign(e instanceof Error ? e : new Error(String(e)), { partial: { records, memory } as ApplyResult });
    }
    records.push({
      id: txn.id,
      date: txn.date,
      amount: txn.amount,
      itemization: { retailer, orderIds: card.charge.orderIds, lines },
      before: { categoryId: txn.categoryId, memo: txn.memo },
      split: write.kind === "split",
    });
    memory.push(...plan.memory);
  }
  return { records, memory };
}

/** Put a transaction back the way it was before it was itemized. */
export async function undoRecord(client: WriteClient, record: ItemizedRecord): Promise<void> {
  const id = Number(record.id);
  if (record.split) await client.unsplitTransaction(id);
  await client.updateTransaction(id, {
    category_id: record.before.categoryId !== null ? Number(record.before.categoryId) : null,
    notes: record.before.memo || null,
  });
}

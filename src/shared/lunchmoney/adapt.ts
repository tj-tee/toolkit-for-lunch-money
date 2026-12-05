// Between Lunch Money's API and the retailer modules. Pure.
//
// The one place the sign flips: Lunch Money says positive = money out, the
// retailer modules (ported from Farlo) say negative = money out.

import type { Transaction } from "../model";
import type { ItemizePlan, ItemizedLine } from "../retailers/itemize";
import { summaryMemo } from "../retailers/itemize";
import type { LmRawCategory, LmRawTransaction, LmSplitChild } from "./api";

const toCents = (n: number) => Math.round(n * 100);

/** A retailer-module amount (negative = out) as Lunch Money's decimal string (positive = out). */
export function lmAmount(amount: number): string {
  const cents = -toCents(amount);
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

export function toTransaction(raw: LmRawTransaction): Transaction {
  const accountId =
    raw.plaid_account_id != null ? `plaid:${raw.plaid_account_id}` : raw.manual_account_id != null ? `manual:${raw.manual_account_id}` : undefined;
  const payee = (raw.payee ?? "").trim();
  const original = (raw.original_name ?? "").trim();
  return {
    id: String(raw.id),
    date: raw.date,
    amount: -toCents(Number(raw.amount)) / 100,
    payee,
    ...(original && original !== payee ? { importDescription: original } : {}),
    categoryId: raw.category_id != null ? String(raw.category_id) : null,
    memo: raw.notes ?? "",
    ...(accountId ? { accountId } : {}),
  };
}

/** Why Lunch Money won't let us itemize this row, or null when it can be. */
export function notItemizableReason(raw: LmRawTransaction): string | null {
  if (raw.split_parent_id != null) return "Already split";
  if (raw.is_split_parent) return "Already split";
  if (raw.is_group_parent || raw.group_parent_id != null) return "Part of a transaction group";
  if (raw.recurring_id != null) return "Recurring transactions can't be split";
  if (raw.is_pending) return "Still pending";
  return null;
}

export interface CategoryOption {
  id: string;
  name: string;
  /** The category group's name, when it has one. */
  group: string | null;
}

/** Categories a transaction can be assigned to: not groups, not archived. Group order, then name. */
export function categoryOptions(categories: LmRawCategory[]): CategoryOption[] {
  const byId = new Map(categories.map((c) => [c.id, c] as const));
  return categories
    .filter((c) => !c.is_group && !c.archived)
    .map((c) => ({
      id: String(c.id),
      name: (c.name ?? "").trim() || `Category ${c.id}`,
      group: c.group_id != null ? (byId.get(c.group_id)?.name ?? "").trim() || null : null,
    }))
    .sort((a, b) => (a.group ?? "").localeCompare(b.group ?? "") || a.name.localeCompare(b.name));
}

/** What to send Lunch Money for one itemized transaction. */
export type LmWrite =
  | { kind: "none" }
  | { kind: "update"; id: number; body: { category_id?: number; notes?: string } }
  | { kind: "split"; id: number; parentNotes: string | null; children: LmSplitChild[] };

/**
 * Turn Farlo's `planItemize` result into Lunch Money calls.
 *
 * - One category for everything: `PUT` the category (and the memo, if any).
 * - Several: split, one child per category portion. Each child's notes name
 *   the items in that portion ("Greenies Original, Dog Bed +2 more"), and the
 *   parent keeps the full memo (written before the split; a split parent
 *   can't be edited).
 * - Lunch Money needs at least two children, so a "split" with one portion
 *   (every line left uncategorized) becomes a memo-only update.
 *
 * Throws if the children don't add up to the transaction to the cent, so a
 * bad split is never sent.
 */
export function planLmWrite(transaction: Pick<Transaction, "id" | "amount">, lines: ItemizedLine[], plan: ItemizePlan, refund = false): LmWrite {
  const id = Number(transaction.id);
  if (plan.splits.length < 2) {
    const body: { category_id?: number; notes?: string } = {};
    if (plan.categoryId !== null) body.category_id = Number(plan.categoryId);
    if (plan.memo !== null) body.notes = plan.memo;
    return Object.keys(body).length ? { kind: "update", id, body } : { kind: "none" };
  }
  const children: LmSplitChild[] = plan.splits.map((s) => ({
    amount: lmAmount(s.amount),
    category_id: s.categoryId !== null ? Number(s.categoryId) : null,
    notes: summaryMemo(lines.filter((l) => l.categoryId === s.categoryId), refund) || null,
  }));
  const childCents = plan.splits.reduce((t, s) => t + toCents(s.amount), 0);
  if (childCents !== toCents(transaction.amount)) {
    throw new Error(`Split portions add up to ${childCents / 100}, not ${transaction.amount}.`);
  }
  return { kind: "split", id, parentNotes: plan.memo, children };
}

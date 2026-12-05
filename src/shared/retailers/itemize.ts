// Turning an itemized retailer charge into the write: a category, or a split.
//
// Every item line already carries its share of the charge (`allocateCharge`),
// so the lines add up to the transaction. If they all land in one category the
// transaction simply gets that category; otherwise lines that share a category
// merge into one split portion (three groceries and a lamp → two portions, not
// four). Pure; the dialog writes the result.

import { normalizeItemName, type ItemCategory, type Split, type Transaction } from "../model";
import { roundMoney } from "../money";

export interface ItemizedLine {
  name: string;
  /** This line's share of the transaction, in the transaction's sign. */
  amount: number;
  /** null = left unassigned (a split portion with no category). */
  categoryId: string | null;
}

export interface ItemizePlan {
  /** Set on the transaction. */
  categoryId: string | null;
  /** Split rows to write (empty when one category covers everything). */
  splits: Omit<Split, "id">[];
  /** The memo to set, or null to leave the existing one. */
  memo: string | null;
  /** Item memory to teach (only lines that were given a category). */
  memory: ItemCategory[];
}

const MEMO_MAX = 140;

/** A memo written from the full item list may run longer than a summary. */
const ITEMS_MEMO_MAX = 500;

/** Size/count/pack tokens that say nothing about *what* an item is. */
const NOISE = /^(\d+(\.\d+)?(oz|fl|lb|lbs|ct|count|pk|pack|g|kg|ml|l|in|ft|qt|gal|w|v)?\.?|oz|fl|lb|lbs|ct|count|pack|pk|x|-|&)$/i;

/**
 * A retailer's product title cut down to what the item is: the part before
 * the first comma / dash / pipe / bracket, without size and pack noise, at most
 * four words ("Greenies Original Large Natural Dog Dental Care Dog Treats, 36
 * oz" → "Greenies Original Large Natural"). A "(×2)" count is kept.
 */
export function shortItemName(name: string): string {
  const count = name.match(/\s\(×\d+\)$/)?.[0] ?? "";
  const base = name.replace(/\s\(×\d+\)$/, "").replace(/^\(\d+ pack\)\s*/i, "");
  const head = base.split(/\s*(?:,|\s-\s|\s–\s|\||\(|\[)\s*/)[0] || base;
  const words = head.split(/\s+/).filter((w) => w && !NOISE.test(w));
  const short = (words.length ? words : head.split(/\s+/)).slice(0, 4).join(" ");
  return (short || name).trim() + count;
}

/**
 * A short memo: the biggest items' short names (by their share of the
 * charge), then "+N more" — e.g. "Greenies Original Large Natural, Pepperidge
 * Farm Farmhouse Sourdough +15 more". A refund reads "Return: …".
 */
export function summaryMemo(lines: Pick<ItemizedLine, "name" | "amount">[], refund = false, max = MEMO_MAX): string {
  const sorted = lines.filter((l) => l.name.trim()).sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount));
  const names = Array.from(new Set(sorted.map((l) => shortItemName(l.name))));
  const prefix = refund ? "Return: " : "";
  let text = "";
  for (let n = Math.min(names.length, 3); n >= 1; n--) {
    const rest = names.length - n;
    text = `${prefix}${names.slice(0, n).join(", ")}${rest > 0 ? ` +${rest} more` : ""}`;
    if (text.length <= max) return text;
  }
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/** Every item's full name after the order label ("Walmart 2000153-…: A, B, C"). */
export function itemsMemo(lines: Pick<ItemizedLine, "name">[], label: string, max = ITEMS_MEMO_MAX): string {
  const text = `${label}: ${lines.map((l) => l.name.trim()).filter(Boolean).join(", ")}`;
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/**
 * Plan the write for `transaction` from its item lines. `label` is how the
 * memo names the source ("Amazon 112-3456789-0123456"). Without `memo`, the
 * memo is only filled when the transaction has none — a note the user wrote
 * stays; with `memo` (the dialog's memo field) that text is written as is.
 */
export function planItemize(
  transaction: Pick<Transaction, "id" | "amount" | "memo">,
  lines: ItemizedLine[],
  label: string,
  retailer: string,
  memoOverride?: string
): ItemizePlan {
  const distinct = Array.from(new Set(lines.map((l) => l.categoryId)));
  const single = distinct.length === 1 && distinct[0] !== null ? distinct[0] : null;

  const splits: Omit<Split, "id">[] = [];
  if (single === null) {
    const byCategory = new Map<string | null, number>();
    for (const l of lines) byCategory.set(l.categoryId, roundMoney((byCategory.get(l.categoryId) ?? 0) + l.amount));
    for (const [categoryId, amount] of Array.from(byCategory)) {
      splits.push({ transactionId: transaction.id, categoryId, amount });
    }
    // Cent drift can't happen with allocated lines, but never write a split that
    // doesn't add up: put any remainder on the largest portion.
    const drift = roundMoney(transaction.amount - splits.reduce((s, p) => s + p.amount, 0));
    if (drift !== 0 && splits.length > 0) {
      const largest = splits.reduce((a, b) => (Math.abs(b.amount) > Math.abs(a.amount) ? b : a));
      largest.amount = roundMoney(largest.amount + drift);
    }
  }

  const names = lines.map((l) => l.name.trim()).filter(Boolean);
  const memoText = `${label}: ${names.join(", ")}`;
  const memo = memoOverride !== undefined
    ? memoOverride.trim() === transaction.memo.trim()
      ? null
      : memoOverride.trim()
    : transaction.memo.trim()
    ? null
    : memoText.length > MEMO_MAX
      ? `${memoText.slice(0, MEMO_MAX - 1).trimEnd()}…`
      : memoText;

  const memory: ItemCategory[] = [];
  const seen = new Set<string>();
  for (const l of lines) {
    if (!l.categoryId) continue;
    const id = normalizeItemName(l.name);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    memory.push({ id, name: l.name.trim(), categoryId: l.categoryId, retailer });
  }

  return { categoryId: single, splits, memo, memory };
}

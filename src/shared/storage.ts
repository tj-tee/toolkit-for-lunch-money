// What the itemizer keeps, in `chrome.storage.local` (this browser only;
// never synced). The Lunch Money token lives here too.

import type { ItemCategory, Itemization, Transaction } from "./model";

const TOKEN = "lmToken";
const MEMORY = "itemMemory";
const ITEMIZED = "itemized";

/** A transaction this extension itemized: enough for a later refund to find its purchase. */
export interface ItemizedRecord {
  id: string;
  date: string;
  amount: number;
  itemization: Itemization;
  /** What it was before, for undo. */
  before: { categoryId: string | null; memo: string };
  /** True when the write was a split (undo = unsplit). */
  split: boolean;
}

async function get<T>(key: string, fallback: T): Promise<T> {
  const result = await chrome.storage.local.get(key);
  return (result[key] as T | undefined) ?? fallback;
}

export const getToken = () => get<string | null>(TOKEN, null);
export const setToken = (token: string | null) =>
  token ? chrome.storage.local.set({ [TOKEN]: token }) : chrome.storage.local.remove(TOKEN);

export async function getMemory(): Promise<ItemCategory[]> {
  return Object.values(await get<Record<string, ItemCategory>>(MEMORY, {}));
}

export async function putMemory(rows: ItemCategory[]): Promise<void> {
  if (!rows.length) return;
  const all = await get<Record<string, ItemCategory>>(MEMORY, {});
  for (const r of rows) all[r.id] = r;
  await chrome.storage.local.set({ [MEMORY]: all });
}

/** Forget every remembered item → category. */
export async function clearMemory(): Promise<void> {
  await chrome.storage.local.remove(MEMORY);
}

export async function getItemized(): Promise<Record<string, ItemizedRecord>> {
  return get<Record<string, ItemizedRecord>>(ITEMIZED, {});
}

export async function putItemized(record: ItemizedRecord): Promise<void> {
  const all = await getItemized();
  all[record.id] = record;
  await chrome.storage.local.set({ [ITEMIZED]: all });
}

export async function removeItemized(id: string): Promise<void> {
  const all = await getItemized();
  delete all[id];
  await chrome.storage.local.set({ [ITEMIZED]: all });
}

/** Itemized records as transactions, the shape `purchasedItems` (refund pairing) reads. */
export function itemizedAsTransactions(records: Record<string, ItemizedRecord>): Transaction[] {
  return Object.values(records).map((r) => ({
    id: r.id,
    date: r.date,
    amount: r.amount,
    payee: "",
    categoryId: null,
    memo: "",
    itemization: r.itemization,
  }));
}

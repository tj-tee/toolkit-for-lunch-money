// The transaction shape the retailer modules work on.
//
// The modules in `retailers/` are ported unchanged from Farlo, so this file
// keeps the parts of Farlo's `db.ts` they use, and nothing else. Lunch Money
// transactions are converted into this shape by `lunchmoney/adapt.ts`.
//
// Sign convention (Farlo's, NOT Lunch Money's): negative = money out,
// positive = money in. Lunch Money's API is the opposite; the adapter flips it.

export interface Itemization {
  /** `"amazon"` / `"walmart"`. */
  retailer: string;
  /** Order numbers as the retailer displays them. */
  orderIds: string[];
  lines: { name: string; amount: number; categoryId: string | null }[];
}

export interface Transaction {
  /** Lunch Money transaction id, as a string. */
  id: string;
  /** `YYYY-MM-DD` */
  date: string;
  /** Negative = money out. */
  amount: number;
  payee: string;
  /** The raw bank description, when Lunch Money has one (`original_name`). */
  importDescription?: string;
  /** Lunch Money category id, as a string; null when uncategorized. */
  categoryId: string | null;
  memo: string;
  /** Lunch Money account id (`plaid:123` / `manual:45`), informational. */
  accountId?: string;
  /** Set once this extension itemized the transaction (kept in extension storage). */
  itemization?: Itemization | null;
}

export interface Split {
  id: string;
  transactionId: string;
  /** Lunch Money category id, or null for a portion left uncategorized. */
  categoryId: string | null;
  /** Same sign as the transaction; the splits add up to it. */
  amount: number;
}

/** Item memory: which category an item went to last time. */
export interface ItemCategory {
  /** `normalizeItemName(name)`: the key. */
  id: string;
  /** The item's name as last seen. */
  name: string;
  categoryId: string;
  /** Which retailer taught it (`"amazon"`, ...), informational. */
  retailer: string;
}

/** The key item memory matches on: lowercased, whitespace collapsed, trimmed. */
export function normalizeItemName(name: string): string {
  return name.toLowerCase().replace(/\s+/g, " ").trim().slice(0, 200);
}

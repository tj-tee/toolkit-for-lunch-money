// A thin Lunch Money v2 client: only the calls the itemizer needs.
//
// Reference: https://lunchmoney.dev/v2/docs (spec v2.11.2). Endpoints used:
//   GET    /me
//   GET    /categories
//   GET    /transactions            (paginated with limit/offset + has_more)
//   PUT    /transactions/{id}       (category_id / notes on one transaction)
//   POST   /transactions/split/{id} (child_transactions: amounts sum to the parent)
//   DELETE /transactions/split/{id} (unsplit: undo)
//
// Amounts are Lunch Money's sign: positive = money out. Conversion to the
// retailer modules' sign (negative = out) lives in `adapt.ts`, nowhere else.

export const LM_BASE = "https://api.lunchmoney.dev/v2";

export interface LmRawTransaction {
  id: number;
  date: string;
  /** A decimal string ("88.4500"); positive = money out. */
  amount: string | number;
  currency?: string;
  payee?: string | null;
  original_name?: string | null;
  notes?: string | null;
  category_id?: number | null;
  status?: string;
  is_pending?: boolean;
  recurring_id?: number | null;
  is_split_parent?: boolean;
  split_parent_id?: number | null;
  is_group_parent?: boolean;
  group_parent_id?: number | null;
  manual_account_id?: number | null;
  plaid_account_id?: number | null;
  children?: LmRawTransaction[];
}

export interface LmRawCategory {
  id: number;
  name?: string | null;
  is_group?: boolean;
  group_id?: number | null;
  is_income?: boolean;
  archived?: boolean;
  children?: LmRawCategory[];
}

export interface LmUser {
  user_name?: string;
  user_email?: string;
  account_id?: number;
  budget_name?: string;
  primary_currency?: string;
}

export interface LmSplitChild {
  /** Decimal string, Lunch Money's sign; the children add up to the parent. */
  amount: string;
  category_id: number | null;
  notes?: string | null;
}

export class LmError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "LmError";
  }
}

/** The first readable message in a Lunch Money error body. */
function errorMessage(body: unknown, status: number): string {
  const b = body as { message?: string; errors?: { errMsg?: string }[] } | null;
  const detail = b?.errors?.map((e) => e.errMsg).filter(Boolean).join("; ");
  if (detail) return detail;
  if (b?.message) return b.message;
  if (status === 401) return "Lunch Money rejected the access token. Check it in the toolkit settings.";
  if (status === 429) return "Lunch Money is rate limiting requests. Wait a minute and try again.";
  return `Lunch Money returned HTTP ${status}.`;
}

export class LmClient {
  constructor(private readonly token: string, private readonly base: string = LM_BASE) {}

  private async request<T>(method: string, path: string, options: { params?: Record<string, string>; body?: unknown } = {}): Promise<T> {
    const url = new URL(this.base + path);
    for (const [k, v] of Object.entries(options.params ?? {})) url.searchParams.set(k, v);
    let res: Response;
    try {
      res = await fetch(url.toString(), {
        method,
        headers: {
          Authorization: `Bearer ${this.token}`,
          Accept: "application/json",
          ...(options.body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      });
    } catch {
      throw new LmError("Couldn't reach Lunch Money. Check your connection and try again.", 0);
    }
    const text = await res.text();
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = null;
    }
    if (!res.ok) throw new LmError(errorMessage(body, res.status), res.status);
    return body as T;
  }

  me(): Promise<LmUser> {
    return this.request<LmUser>("GET", "/me");
  }

  /** Every category and group, flattened (the default response nests children under groups). */
  async categories(): Promise<LmRawCategory[]> {
    const res = await this.request<{ categories?: LmRawCategory[] }>("GET", "/categories");
    const out: LmRawCategory[] = [];
    const seen = new Set<number>();
    const add = (c: LmRawCategory, group: LmRawCategory | null) => {
      if (seen.has(c.id)) return;
      seen.add(c.id);
      out.push({ ...c, group_id: c.group_id ?? group?.id ?? null, is_income: c.is_income ?? group?.is_income ?? false });
    };
    for (const c of res.categories ?? []) {
      add(c, null);
      for (const child of c.children ?? []) add(child, c);
    }
    return out;
  }

  /**
   * Transactions dated in [start, end], every page. Split parents are left out
   * (Lunch Money's default), so an already-split charge shows up only as its
   * children, which carry `split_parent_id`.
   */
  async transactions(start: string, end: string): Promise<LmRawTransaction[]> {
    const limit = 500;
    const out: LmRawTransaction[] = [];
    for (let page = 0; page < 40; page++) {
      const res = await this.request<{ transactions?: LmRawTransaction[]; has_more?: boolean }>("GET", "/transactions", {
        params: { start_date: start, end_date: end, limit: String(limit), offset: String(page * limit) },
      });
      const rows = res.transactions ?? [];
      out.push(...rows);
      if (!res.has_more || rows.length === 0) break;
    }
    return out;
  }

  updateTransaction(id: number, body: { category_id?: number | null; notes?: string | null }): Promise<LmRawTransaction> {
    return this.request<LmRawTransaction>("PUT", `/transactions/${id}`, { body });
  }

  /** Split into 2–500 children; returns the parent with `children` populated. */
  splitTransaction(id: number, children: LmSplitChild[]): Promise<LmRawTransaction> {
    return this.request<LmRawTransaction>("POST", `/transactions/split/${id}`, { body: { child_transactions: children } });
  }

  /** Undo a split: deletes the children and restores the parent. */
  async unsplitTransaction(id: number): Promise<void> {
    await this.request<null>("DELETE", `/transactions/split/${id}`);
  }
}

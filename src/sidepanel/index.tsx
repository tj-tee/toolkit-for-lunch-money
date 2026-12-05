// The itemizer, in Chrome's side panel: Lunch Money's Amazon/Walmart
// transactions on one side, the retailer's orders on the other, and a review
// card per matched charge whose items you categorize and apply.

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import "../ui/lm.css";
import "./sidepanel.css";
import { LmClient } from "../shared/lunchmoney/api";
import { categoryOptions, notItemizableReason, toTransaction, type CategoryOption } from "../shared/lunchmoney/adapt";
import type { ItemCategory, Transaction } from "../shared/model";
import { addDays } from "../shared/money";
import { buildAmazonReview } from "../shared/retailers/amazon-review";
import { summaryMemo } from "../shared/retailers/itemize";
import { CHARGE_POST_WINDOW, mightBeAmazon } from "../shared/retailers/match";
import { purchasedItems, type OrderCharge, type Review, type ReviewCard } from "../shared/retailers/retail-review";
import { buildWalmartReview, looksLikeWalmart, WALMART_POST_WINDOW } from "../shared/retailers/walmart";
import type { ReaderProgress } from "../shared/messages";
import {
  getItemized,
  getMemory,
  getToken,
  itemizedAsTransactions,
  putItemized,
  putMemory,
  removeItemized,
  setToken,
  type ItemizedRecord,
} from "../shared/storage";
import { applyCard, undoRecord } from "./apply";
import { readRetailer, showRetailerTab, type Retailer } from "./tabs";

const NAMES: Record<Retailer, string> = { amazon: "Amazon", walmart: "Walmart" };
const today = () => new Date().toLocaleDateString("en-CA"); // YYYY-MM-DD, local
const money = (n: number) => n.toLocaleString(undefined, { style: "currency", currency: "USD" });
const shortDate = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" });

/** The retailer's own page for an order. */
function orderUrl(retailer: Retailer, charge: OrderCharge, orderId: string): string {
  if (retailer === "amazon") return `https://www.amazon.com/gp/your-account/order-details?orderID=${encodeURIComponent(orderId)}`;
  const walmartId = (charge as OrderCharge & { walmartId?: string }).walmartId;
  return `https://www.walmart.com/orders/${encodeURIComponent(walmartId ?? orderId.replace(/-/g, ""))}`;
}

const Logo = ({ size = 22 }: { size?: number }) => <img src="icons/icon.svg" width={size} height={size} alt="" className="logo" />;

// --- Connect --------------------------------------------------------------------------------

function Connect({ onConnected }: { onConnected: (token: string) => void }) {
  const [token, setTokenText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function connect(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await new LmClient(token.trim()).me();
      await setToken(token.trim());
      onConnected(token.trim());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="connect-wrap">
      <form className="card connect" onSubmit={connect}>
        <Logo size={40} />
        <h1>Connect Lunch Money</h1>
        <p className="muted">
          The itemizer splits Amazon and Walmart charges by item. Paste an access token from{" "}
          <a href="https://my.lunchmoney.app/developers" target="_blank" rel="noreferrer">Lunch Money › Settings › Developers</a>.
        </p>
        <div className="field">
          <label htmlFor="token">Access token</label>
          <input id="token" type="password" value={token} onChange={(e) => setTokenText(e.target.value)} autoFocus autoComplete="off" />
        </div>
        {error && <div className="notice notice--error">{error}</div>}
        <button className="btn btn--primary btn--block" disabled={busy || token.trim().length < 11}>
          {busy ? "Checking…" : "Connect"}
        </button>
        <p className="muted small">Kept in this browser only. Not affiliated with Lunch Money.</p>
      </form>
    </div>
  );
}

// --- Review card ----------------------------------------------------------------------------

type CardStatus = { state: "idle" } | { state: "saving" } | { state: "done"; records: ItemizedRecord[] } | { state: "error"; message: string };

function CategorySelect({ value, options, onChange, placeholder = "No category", label }: { value: string | null; options: CategoryOption[]; onChange: (id: string | null) => void; placeholder?: string; label: string }) {
  const groups = useMemo(() => {
    const map = new Map<string, CategoryOption[]>();
    for (const o of options) map.set(o.group ?? "", [...(map.get(o.group ?? "") ?? []), o]);
    return Array.from(map);
  }, [options]);
  return (
    <select value={value ?? ""} onChange={(e) => onChange(e.target.value || null)} aria-label={label} className={value ? "" : "unset"}>
      <option value="">{placeholder}</option>
      {groups.map(([group, opts]) =>
        group ? (
          <optgroup key={group} label={group}>
            {opts.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          </optgroup>
        ) : (
          opts.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)
        )
      )}
    </select>
  );
}

/** What Apply will do, in words. */
function applyLabel(picks: (string | null)[]): string {
  const groups = new Set(picks);
  if (groups.size > 1) return `Split into ${groups.size}`;
  return picks[0] ? "Set category" : "Save memo";
}

/** "Pets $19.17 · Supplies $53.43": what an applied card wrote, summed across its parts. */
function doneSummary(records: ItemizedRecord[], names: Map<string, string>): string {
  const byCat = new Map<string, number>();
  for (const r of records)
    for (const l of r.itemization.lines) {
      const key = l.categoryId ? names.get(l.categoryId) ?? "Category" : "No category";
      byCat.set(key, (byCat.get(key) ?? 0) + Math.abs(l.amount));
    }
  return Array.from(byCat, ([name, amount]) => `${name} ${money(Math.round(amount * 100) / 100)}`).join(" · ");
}

function Card({
  card, retailer, options, names, picks, memo, status, onPick, onMemo, onApply, onUndo,
}: {
  card: ReviewCard; retailer: Retailer; options: CategoryOption[]; names: Map<string, string>; picks: (string | null)[]; memo: string; status: CardStatus;
  onPick: (index: number | "all", id: string | null) => void; onMemo: (memo: string) => void; onApply: () => void; onUndo: () => void;
}) {
  const t = card.transaction;
  const done = status.state === "done";
  const saving = status.state === "saving";
  return (
    <article className={`card review${done ? " review--done" : ""}`} aria-busy={saving}>
      <header className="review__head">
        <div className="grow">
          <div className="review__payee">{t.payee || NAMES[retailer]}</div>
          <div className="muted small">
            {shortDate(t.date)} ·{" "}
            {card.charge.orderIds.map((id, i) => (
              <React.Fragment key={id}>
                {i > 0 && ", "}
                <a href={orderUrl(retailer, card.charge, id)} target="_blank" rel="noreferrer" title={`Open order ${id} on ${NAMES[retailer]}`}>{id}</a>
              </React.Fragment>
            ))}
          </div>
        </div>
        <div className="review__amount num">{money(Math.abs(t.amount))}</div>
      </header>

      {(card.refund || card.parts.length > 1 || card.approximate) && !done && (
        <div className="row">
          {card.refund && <span className="pill pill--accent">Refund</span>}
          {card.parts.length > 1 && <span className="pill">{card.parts.length} charges · {money(card.groupTotal ?? 0)} order</span>}
          {card.approximate && <span className="pill pill--warn" title="The order's charges didn't settle exactly which items this one covers.">Check items</span>}
        </div>
      )}

      {done ? (
        <div className="review__done">
          <span className="pill pill--ok">Done</span>
          <span className="small grow">{doneSummary(status.records, names)}</span>
          <button className="btn btn--quiet" onClick={onUndo}>Undo</button>
        </div>
      ) : (
        <>
          <ul className="lines">
            {card.lines.map((l, i) => (
              <li key={i}>
                <span className="lines__name" title={l.name}>{l.name}</span>
                <span className="lines__amount num">{money(Math.abs(l.amount))}</span>
                <CategorySelect value={picks[i]} options={options} onChange={(id) => onPick(i, id)} label={`Category for ${l.name}`} />
              </li>
            ))}
          </ul>

          {card.lines.length > 1 && (
            <div className="row review__all">
              <span className="label">All items</span>
              <div className="grow">
                <CategorySelect value={null} options={options} onChange={(id) => onPick("all", id)} placeholder="Set every item…" label="Set every item's category" />
              </div>
            </div>
          )}

          <details className="review__memo">
            <summary>Memo <span className="muted memo-preview">{memo}</span></summary>
            <input value={memo} onChange={(e) => onMemo(e.target.value)} aria-label="Memo" />
          </details>

          {status.state === "error" && <div className="notice notice--error">{status.message}</div>}

          <footer className="review__foot">
            <button className="btn btn--primary" onClick={onApply} disabled={saving}>
              {saving ? <><span className="spinner" aria-hidden="true" /> Saving…</> : applyLabel(picks)}
            </button>
          </footer>
        </>
      )}
    </article>
  );
}

// --- Main -----------------------------------------------------------------------------------

interface Data {
  options: CategoryOption[];
  names: Map<string, string>;
  validIds: Set<string>;
  rows: Transaction[];
  memory: ItemCategory[];
  itemized: Record<string, ItemizedRecord>;
  start: string;
}

type ReadState =
  | { state: "idle" }
  | { state: "reading"; detail: string }
  | { state: "error"; message: string }
  | { state: "done"; review: Review; notes: string[]; needsScroll: boolean };

function Itemizer({ token, onDisconnect }: { token: string; onDisconnect: () => void }) {
  const client = useMemo(() => new LmClient(token), [token]);
  const [days, setDays] = useState(45);
  const [retailer, setRetailer] = useState<Retailer>("amazon");
  const [data, setData] = useState<Data | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [read, setRead] = useState<ReadState>({ state: "idle" });
  const [picks, setPicks] = useState<Record<string, (string | null)[]>>({});
  const [memos, setMemos] = useState<Record<string, string>>({});
  const [status, setStatus] = useState<Record<string, CardStatus>>({});

  const load = useCallback(async () => {
    setLoadError(null);
    setData(null);
    try {
      const start = addDays(today(), -days);
      const [cats, txns, memory, itemized] = await Promise.all([client.categories(), client.transactions(start, today()), getMemory(), getItemized()]);
      const options = categoryOptions(cats);
      setData({
        options,
        names: new Map(options.map((o) => [o.id, o.name])),
        validIds: new Set(options.map((o) => o.id)),
        rows: txns.filter((r) => notItemizableReason(r) === null).map(toTransaction),
        memory,
        itemized,
        start,
      });
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : String(e));
    }
  }, [client, days]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    const listener = (m: ReaderProgress) => {
      if (m?.type === "reader:progress") setRead((r) => (r.state === "reading" ? { state: "reading", detail: m.detail } : r));
    };
    chrome.runtime.onMessage.addListener(listener);
    return () => chrome.runtime.onMessage.removeListener(listener);
  }, []);

  const candidates = useMemo(
    () => (data ? data.rows.filter((t) => (retailer === "amazon" ? mightBeAmazon(t) : looksLikeWalmart(t))) : []),
    [data, retailer]
  );

  async function readOrders() {
    if (!data) return;
    setRead({ state: "reading", detail: `Opening ${NAMES[retailer]}…` });
    setPicks({});
    setMemos({});
    setStatus({});
    const wantCents = Array.from(new Set(candidates.map((t) => Math.round(Math.abs(t.amount) * 100))));
    const purchases = purchasedItems(itemizedAsTransactions(data.itemized));
    // Read back only as far as the oldest transaction being itemized needs
    // (its charge can be a few days earlier), not to the start of the range.
    const oldest = candidates.map((t) => t.date).reduce((a, b) => (a < b ? a : b), today());
    try {
      if (retailer === "amazon") {
        const res = await readRetailer({ type: "amazon:read", from: addDays(oldest, -CHARGE_POST_WINDOW.after), wantCents });
        if (!res.ok) return setRead({ state: "error", message: res.error });
        const review = buildAmazonReview(res.charges, res.orders, candidates, data.memory, data.validIds, purchases);
        const notes = res.invoiceFailures.length ? [`Couldn't read ${res.invoiceFailures.length} invoice${res.invoiceFailures.length === 1 ? "" : "s"}: ${res.invoiceFailures.join(", ")}`] : [];
        setRead({ state: "done", review, notes, needsScroll: res.needsScroll });
      } else {
        const res = await readRetailer({
          type: "walmart:read",
          from: addDays(oldest, -WALMART_POST_WINDOW.after),
          wantCents,
          wantDates: candidates.filter((t) => t.amount < 0).map((t) => t.date),
          wantRefundDates: candidates.filter((t) => t.amount > 0).map((t) => t.date),
        });
        if (!res.ok) return setRead({ state: "error", message: res.error });
        const review = buildWalmartReview(res.lists, res.orders, candidates, data.memory, data.validIds, purchases);
        const notes = res.detailFailures.length ? [`Couldn't read ${res.detailFailures.length} order${res.detailFailures.length === 1 ? "" : "s"}: ${res.detailFailures.join(", ")}`] : [];
        setRead({ state: "done", review, notes, needsScroll: false });
      }
    } catch (e) {
      setRead({ state: "error", message: e instanceof Error ? e.message : String(e) });
    }
  }

  const key = (card: ReviewCard) => card.transaction.id;
  const picksFor = (card: ReviewCard) => picks[key(card)] ?? card.lines.map((l) => l.categoryId);
  const memoFor = (card: ReviewCard) => memos[key(card)] ?? (card.transaction.memo.trim() || summaryMemo(card.lines, card.refund));
  const label = (card: ReviewCard) => `${NAMES[retailer]} ${card.charge.orderIds.join(", ")}`;
  const statusFor = (card: ReviewCard): CardStatus => {
    const s = status[key(card)];
    if (s) return s;
    const records = card.parts.map((p) => data?.itemized[p.transaction.id]).filter((r): r is ItemizedRecord => !!r);
    return records.length === card.parts.length ? { state: "done", records } : { state: "idle" };
  };

  function pick(card: ReviewCard, index: number | "all", id: string | null) {
    const current = picksFor(card);
    setPicks((p) => ({ ...p, [key(card)]: index === "all" ? current.map(() => id) : current.map((c, i) => (i === index ? id : c)) }));
  }

  async function apply(card: ReviewCard) {
    setStatus((s) => ({ ...s, [key(card)]: { state: "saving" } }));
    const save = async (records: ItemizedRecord[], memory: ItemCategory[]) => {
      for (const r of records) await putItemized(r);
      await putMemory(memory);
    };
    try {
      const result = await applyCard(client, card, picksFor(card), memoFor(card), retailer, label(card));
      await save(result.records, result.memory);
      setData((d) => d && { ...d, memory: [...d.memory, ...result.memory], itemized: { ...d.itemized, ...Object.fromEntries(result.records.map((r) => [r.id, r])) } });
      setStatus((s) => ({ ...s, [key(card)]: { state: "done", records: result.records } }));
    } catch (e: any) {
      if (e?.partial) await save(e.partial.records, e.partial.memory);
      setStatus((s) => ({ ...s, [key(card)]: { state: "error", message: e instanceof Error ? e.message : String(e) } }));
    }
  }

  async function undo(card: ReviewCard) {
    const current = statusFor(card);
    if (current.state !== "done") return;
    setStatus((s) => ({ ...s, [key(card)]: { state: "saving" } }));
    try {
      for (const r of current.records) {
        await undoRecord(client, r);
        await removeItemized(r.id);
      }
      setData((d) => {
        if (!d) return d;
        const itemized = { ...d.itemized };
        for (const r of current.records) delete itemized[r.id];
        return { ...d, itemized };
      });
      setStatus((s) => ({ ...s, [key(card)]: { state: "idle" } }));
    } catch (e) {
      setStatus((s) => ({ ...s, [key(card)]: { state: "error", message: e instanceof Error ? e.message : String(e) } }));
    }
  }

  const reading = read.state === "reading";
  const done = read.state === "done" ? read : null;
  const doneCount = done ? done.review.cards.filter((c) => statusFor(c).state === "done").length : 0;

  return (
    <div className="app">
      <header className="topbar">
        <div className="row brand">
          <Logo />
          <h1>Itemizer</h1>
        </div>
        <div className="row topbar__controls">
          <div className="segmented" role="tablist" aria-label="Retailer">
            {(Object.keys(NAMES) as Retailer[]).map((r) => (
              <button key={r} role="tab" aria-selected={retailer === r} onClick={() => { setRetailer(r); setRead({ state: "idle" }); }}>
                {NAMES[r]}
              </button>
            ))}
          </div>
          <select className="range" value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="How far back">
            {[14, 30, 45, 60, 90, 180].map((d) => <option key={d} value={d}>Last {d} days</option>)}
          </select>
        </div>
      </header>

      <main className="content">
        {loadError && (
          <div className="notice notice--error">
            <span>{loadError}</span>
            <button className="btn btn--basic" onClick={load}>Retry</button>
          </div>
        )}

        {!data && !loadError && (
          <div className="row muted loading"><span className="spinner" aria-hidden="true" /> Loading Lunch Money…</div>
        )}

        {data && (
          <section className="card summary">
            <div className="summary__count">
              <span className="summary__n num">{candidates.length}</span>
              <span className="muted">
                {NAMES[retailer]} transaction{candidates.length === 1 ? "" : "s"} since {shortDate(data.start)}
                {done && done.review.cards.length > 0 && <> · {doneCount} of {done.review.cards.length} done</>}
              </span>
            </div>
            {reading ? (
              <div className="row progress" role="status">
                <span className="spinner" aria-hidden="true" />
                <span>{read.detail}</span>
              </div>
            ) : (
              <div className="row">
                <button className="btn btn--primary grow" onClick={readOrders} disabled={candidates.length === 0}>
                  Read {NAMES[retailer]} orders
                </button>
                <button className="btn" onClick={() => showRetailerTab(retailer)} title={`Show the ${NAMES[retailer]} tab`}>Show tab</button>
                <button className="btn btn--quiet" onClick={load} title="Reload from Lunch Money" aria-label="Reload from Lunch Money">↻</button>
              </div>
            )}
            {candidates.length === 0 && (
              <p className="muted small">No {NAMES[retailer]} transactions in Lunch Money in this range. Try a longer range.</p>
            )}
          </section>
        )}

        {read.state === "error" && (
          <div className="notice notice--error">
            <span>{read.message}</span>
            <button className="btn btn--basic" onClick={readOrders}>Try again</button>
          </div>
        )}

        {done && (
          <section className="stack results">
            {done.needsScroll && (
              <div className="notice notice--warn">
                <span>The Amazon tab hasn't loaded charges old enough for every transaction yet. Scroll down its list a few times, then read again.</span>
                <button className="btn btn--basic" onClick={() => showRetailerTab(retailer)}>Show tab</button>
              </div>
            )}
            {done.notes.map((n) => <div key={n} className="notice notice--warn">{n}</div>)}
            {done.review.cards.length === 0 && (
              <div className="card empty">
                <h3>No matches</h3>
                <p className="muted small">None of the {NAMES[retailer]} charges matched a Lunch Money transaction in this range.</p>
              </div>
            )}
            {done.review.cards.map((card) => (
              <Card
                key={key(card)}
                card={card}
                retailer={retailer}
                options={data!.options}
                names={data!.names}
                picks={picksFor(card)}
                memo={memoFor(card)}
                status={statusFor(card)}
                onPick={(i, id) => pick(card, i, id)}
                onMemo={(m) => setMemos((s) => ({ ...s, [key(card)]: m }))}
                onApply={() => apply(card)}
                onUndo={() => undo(card)}
              />
            ))}
            {(done.review.unmatchedTransactions.length > 0 || done.review.unmatchedCharges.length > 0) && (
              <details className="card unmatched">
                <summary>
                  Didn't match: {done.review.unmatchedTransactions.length} in Lunch Money, {done.review.unmatchedCharges.length} on {NAMES[retailer]}
                </summary>
                <ul>
                  {done.review.unmatchedTransactions.map((t) => (
                    <li key={t.id}><span className="muted">Lunch Money</span><span>{shortDate(t.date)} · {t.payee}</span><span className="num">{money(Math.abs(t.amount))}</span></li>
                  ))}
                  {done.review.unmatchedCharges.map((c) => (
                    <li key={c.key}><span className="muted">{NAMES[retailer]}</span><span>{shortDate(c.date)} · {c.orderIds.join(", ")}</span><span className="num">{money(Math.abs(c.amount))}</span></li>
                  ))}
                </ul>
              </details>
            )}
          </section>
        )}
      </main>

      <footer className="bottombar small">
        <button className="btn btn--link" onClick={() => chrome.runtime.openOptionsPage()}>Settings</button>
        <button className="btn btn--link" onClick={async () => { await setToken(null); onDisconnect(); }}>Disconnect</button>
        <span className="muted">Not affiliated with Lunch Money</span>
      </footer>
    </div>
  );
}

function App() {
  const [token, setTokenState] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    getToken().then(setTokenState);
  }, []);
  if (token === undefined) return null;
  if (!token) return <Connect onConnected={setTokenState} />;
  return <Itemizer token={token} onDisconnect={() => setTokenState(null)} />;
}

createRoot(document.getElementById("root")!).render(<App />);

// The extension's settings page: the Lunch Money connection, the itemizer's
// memory, and the tweaks it makes on Lunch Money's own pages.

import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "../ui/lm.css";
import "./options.css";
import { allFeatures } from "../content/features/features";
import { FeatureSettings, SettingSection } from "../types";
import { getFeatures, onFeaturesChanged, saveFeatures } from "../utils/settings";
import { LmClient } from "../shared/lunchmoney/api";
import { clearMemory, getMemory, getToken, setToken } from "../shared/storage";

const REPO = "https://github.com/tj-tee/toolkit-for-lunch-money";

// --- Lunch Money connection -------------------------------------------------------------------

type Connection = { state: "loading" } | { state: "none" } | { state: "ok"; name: string } | { state: "error"; message: string };

function ConnectionSection() {
  const [connection, setConnection] = useState<Connection>({ state: "loading" });
  const [editing, setEditing] = useState(false);
  const [token, setTokenText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function check() {
    const saved = await getToken();
    if (!saved) return setConnection({ state: "none" });
    try {
      const me = await new LmClient(saved).me();
      setConnection({ state: "ok", name: me.budget_name || me.user_name || "your budget" });
    } catch (e) {
      setConnection({ state: "error", message: e instanceof Error ? e.message : String(e) });
    }
  }
  useEffect(() => {
    check();
  }, []);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await new LmClient(token.trim()).me();
      await setToken(token.trim());
      setTokenText("");
      setEditing(false);
      await check();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function disconnect() {
    await setToken(null);
    setEditing(false);
    setConnection({ state: "none" });
  }

  const showForm = editing || connection.state === "none";
  return (
    <section className="card section">
      <div className="section__head">
        <h2>Lunch Money</h2>
        <p className="muted small">The itemizer reads and splits transactions with a Lunch Money access token, kept in this browser only.</p>
      </div>
      <div className="setting">
        <div className="grow">
          {connection.state === "loading" && <span className="row muted"><span className="spinner" aria-hidden="true" /> Checking…</span>}
          {connection.state === "none" && <span className="muted">Not connected</span>}
          {connection.state === "ok" && <span className="row"><span className="pill pill--ok">Connected</span> {connection.name}</span>}
          {connection.state === "error" && <span className="row"><span className="pill pill--warn">Problem</span> <span className="small">{connection.message}</span></span>}
        </div>
        {connection.state !== "none" && connection.state !== "loading" && !editing && (
          <div className="row">
            <button className="btn" onClick={() => setEditing(true)}>Change token</button>
            <button className="btn btn--quiet" onClick={disconnect}>Disconnect</button>
          </div>
        )}
      </div>
      {showForm && (
        <form className="setting setting--form" onSubmit={save}>
          <div className="field grow">
            <label htmlFor="token">
              Access token ·{" "}
              <a href="https://my.lunchmoney.app/developers" target="_blank" rel="noreferrer">get one from Lunch Money</a>
            </label>
            <input id="token" type="password" value={token} onChange={(e) => setTokenText(e.target.value)} autoComplete="off" />
          </div>
          <div className="row">
            {editing && <button type="button" className="btn btn--quiet" onClick={() => setEditing(false)}>Cancel</button>}
            <button className="btn btn--primary" disabled={busy || token.trim().length < 11}>{busy ? "Checking…" : "Connect"}</button>
          </div>
          {error && <div className="notice notice--error grow">{error}</div>}
        </form>
      )}
    </section>
  );
}

// --- Itemizer memory ---------------------------------------------------------------------------

function MemorySection() {
  const [count, setCount] = useState<number | null>(null);
  const [confirming, setConfirming] = useState(false);
  useEffect(() => {
    getMemory().then((m) => setCount(m.length));
  }, []);
  async function forget() {
    await clearMemory();
    setCount(0);
    setConfirming(false);
  }
  return (
    <section className="card section">
      <div className="section__head">
        <h2>Itemizer</h2>
        <p className="muted small">When you categorize an item, the itemizer remembers it and suggests the same category next time.</p>
      </div>
      <div className="setting">
        <div className="grow">
          <div className="setting__name">Remembered items</div>
          <div className="muted small num">{count === null ? "…" : `${count} item${count === 1 ? "" : "s"}`}</div>
        </div>
        {confirming ? (
          <div className="row">
            <button className="btn btn--quiet" onClick={() => setConfirming(false)}>Cancel</button>
            <button className="btn btn--basic" onClick={forget}>Forget all</button>
          </div>
        ) : (
          <button className="btn" onClick={() => setConfirming(true)} disabled={!count}>Forget…</button>
        )}
      </div>
    </section>
  );
}

// --- Tweaks on Lunch Money ----------------------------------------------------------------------

function FeaturesSection() {
  const [features, setFeatures] = useState<Record<string, FeatureSettings> | null>(null);
  useEffect(() => {
    getFeatures().then(setFeatures);
    return onFeaturesChanged(setFeatures);
  }, []);

  function toggle(id: string, enabled: boolean) {
    if (!features) return;
    const next = { ...features, [id]: { ...features[id], enabled } };
    setFeatures(next);
    saveFeatures(next);
  }

  const bySection = allFeatures.reduce((acc, f) => {
    (acc[f.section] ??= []).push(f);
    return acc;
  }, {} as Partial<Record<SettingSection, FeatureSettings[]>>);

  return (
    <section className="card section">
      <div className="section__head">
        <h2>On Lunch Money</h2>
        <p className="muted small">Tweaks to Lunch Money's own pages. Changes apply right away.</p>
      </div>
      {Object.entries(bySection).map(([section, list]) => (
        <div key={section} className="group">
          <div className="group__label">{section}</div>
          {list!.map((f) => (
            <label key={f.id} className="setting setting--toggle" htmlFor={`f-${f.id}`}>
              <div className="grow">
                <div className="setting__name">{f.name}</div>
                <div className="muted small">{f.description}</div>
              </div>
              <span className="switch">
                <input
                  id={`f-${f.id}`}
                  type="checkbox"
                  role="switch"
                  checked={features?.[f.id]?.enabled ?? f.default}
                  disabled={!features}
                  onChange={(e) => toggle(f.id, e.target.checked)}
                />
                <span aria-hidden="true" />
              </span>
            </label>
          ))}
        </div>
      ))}
    </section>
  );
}

// --- Page ------------------------------------------------------------------------------------------

function OptionsPage() {
  const version = chrome.runtime.getManifest().version;
  return (
    <div className="page">
      <header className="page__head">
        <img src="icons/icon.svg" width={36} height={36} alt="" className="logo" />
        <div>
          <h1>Toolkit for Lunch Money</h1>
          <p className="muted small">Settings</p>
        </div>
      </header>
      <ConnectionSection />
      <MemorySection />
      <FeaturesSection />
      <footer className="page__foot muted small">
        <span className="num">Version {version}</span>
        <a href={REPO} target="_blank" rel="noreferrer">GitHub</a>
        <span>Not affiliated with Lunch Money or Lunchbag Labs, Inc.</span>
      </footer>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<OptionsPage />);

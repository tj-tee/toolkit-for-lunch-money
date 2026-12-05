import React, { useEffect } from "react";
import { agreesWithLm, assignRemainder, autoFill, formatForInput, parseAmount, remainingCents, signedSplits } from "./split-math";

// Lunch Money's Split Transaction dialog, as captured November 2026:
//
//   .split-amount-left      "Original amount: -$99.25 <br> Amount left to split: <span>-$108.50</span>"
//   #split-view > .transaction-details   one per split
//     .equal.width.fields   the Amount row
//       .editable-price-negative[.positive]   the sign toggle: class "positive" = +, none = −
//       input#split-amount-N                   the amount WITHOUT its sign
//
// Lunch Money counts each split as its box × its toggle, and "left to split"
// = original − Σ those. The math here does the same from what's on screen
// (`signedSplits`); Lunch Money's own figure is only checked afterwards.
//
// Writing a split is done the way a person does it, because Lunch Money only
// commits an amount when the box is left, not while it's being edited (setting
// the value alone changed the box but not "left to split"):
//   1. flip the sign toggle first, if the sign has to change;
//   2. focus the box, set the value (native setter + `input`, which React needs),
//      a key-up and `change`;
//   3. leave the box (blur), which commits it.
//
// Everything is looked up at the moment it's used (event delegation on the
// split view), never held: React can replace the inputs when a split is added
// or removed, and a held reference would then point at a detached box.
const SELECTORS = {
  view: "#split-view",
  left: ".split-amount-left",
  leftValue: ".split-amount-left span",
  split: ".transaction-details",
  amountRow: ".equal.width.fields",
  amountInput: 'input[id^="split-amount-"]',
  signToggle: ".editable-price-negative",
} as const;

const BUTTON_CLASS = "toolkit-quick-assign-btn";

const nativeValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;

const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => setTimeout(r, 0)));

/** Enter a value into a box the way typing then tabbing out would, so Lunch Money commits it. */
async function enterValue(input: HTMLInputElement, value: string) {
  // Focus goes back where it was afterwards, so a write never leaves the
  // person's cursor somewhere else.
  const before = document.activeElement as HTMLElement | null;
  input.focus();
  input.select();
  nativeValue.call(input, value);
  input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: value }));
  input.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: value.slice(-1) }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
  await nextFrame(); // let React apply the new value before the commit
  input.blur();
  if (before && before !== input && before !== document.body && before.isConnected) before.focus();
}

const toggleSign = (split: Element): 1 | -1 | null => {
  const toggle = split.querySelector(SELECTORS.signToggle);
  return toggle ? (toggle.classList.contains("positive") ? 1 : -1) : null;
};

interface DialogState {
  splits: Element[];
  /** Signed cents, as Lunch Money counts them; null = empty box. */
  amounts: (number | null)[];
  /** The original transaction amount, signed. */
  totalCents: number;
  /** Lunch Money's own "left to split", signed, for checking afterwards. */
  lmLeftCents: number | null;
}

function readDialog(view: Element, locale: string): DialogState | null {
  const root = view.closest(".modal") ?? view.parentElement ?? document;
  const leftBox = root.querySelector(SELECTORS.left);
  const original = parseAmount(leftBox?.textContent?.match(/Original amount:\s*([\s\S]*?)(?:Amount left|$)/)?.[1], locale);
  if (original === null || original === 0) return null;
  const lmLeft = parseAmount(root.querySelector(SELECTORS.leftValue)?.textContent, locale);

  const splits = Array.from(view.querySelectorAll(`:scope > ${SELECTORS.split}`)).filter((s) => s.querySelector(SELECTORS.amountInput));
  const magnitudes = splits.map((s) => {
    const v = parseAmount(s.querySelector<HTMLInputElement>(SELECTORS.amountInput)!.value, locale);
    return v === null ? null : Math.abs(v);
  });
  const amounts = signedSplits(original, magnitudes, splits.map(toggleSign));
  return { splits, amounts, totalCents: original, lmLeftCents: lmLeft };
}

/**
 * Write a signed amount into split `index`: sign toggle first (if it must
 * change), then the size, entered and committed like typing. Everything is
 * re-read between steps, since each one can make React re-render.
 */
async function writeSplit(view: Element, locale: string, index: number, cents: number) {
  const splitAt = () => readDialog(view, locale)?.splits[index];
  const toggled = splitAt();
  const toggle = toggled?.querySelector<HTMLElement>(SELECTORS.signToggle);
  if (toggle && toggleSign(toggled!) !== Math.sign(cents)) {
    toggle.click();
    await nextFrame();
  }
  const input = splitAt()?.querySelector<HTMLInputElement>(SELECTORS.amountInput);
  if (!input) return;
  await enterValue(input, formatForInput(Math.abs(cents)));
  await nextFrame();

  // Check Lunch Money agrees; if not, say so in the console (for bug reports).
  const after = readDialog(view, locale);
  if (after && !agreesWithLm(after.totalCents, after.amounts, after.lmLeftCents)) {
    console.warn("[Toolkit for Lunch Money] Split helper: Lunch Money's \"left to split\" doesn't match the splits after writing.", {
      original: after.totalCents / 100,
      splits: after.amounts.map((c) => (c === null ? null : c / 100)),
      expectedLeft: remainingCents(after.totalCents, after.amounts) / 100,
      lunchMoneyLeft: after.lmLeftCents === null ? null : after.lmLeftCents / 100,
    });
  }
}

function makeButton(): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = `${BUTTON_CLASS} ui orange icon basic button`;
  button.title = "Make this split the rest of the total";
  button.setAttribute("aria-label", "Make this split the rest of the total");
  button.style.cssText = "height:36px;width:36px;margin:0 6px 0 0;position:static;flex:none";
  const icon = document.createElement("i");
  icon.className = "balance scale icon";
  icon.style.margin = "0";
  icon.setAttribute("aria-hidden", "true");
  button.appendChild(icon);
  button.addEventListener("mouseenter", () => !button.disabled && button.classList.remove("basic"));
  button.addEventListener("mouseleave", () => button.classList.add("basic"));
  return button;
}

function setUp(view: HTMLElement, locale: string): () => void {
  let busy = false;

  const refresh = () => {
    // One button per amount row (a row React re-created gets a new one).
    view.querySelectorAll<HTMLElement>(`:scope > ${SELECTORS.split}`).forEach((split) => {
      const row = split.querySelector<HTMLElement>(SELECTORS.amountRow);
      if (!row || !row.querySelector(SELECTORS.amountInput)) return;
      const buttons = row.querySelectorAll(`.${BUTTON_CLASS}`);
      buttons.forEach((b, i) => i > 0 && b.remove());
      if (buttons.length === 0) row.prepend(makeButton());
    });
    const state = readDialog(view, locale);
    const balanced = !state || remainingCents(state.totalCents, state.amounts) === 0;
    view.querySelectorAll<HTMLButtonElement>(`.${BUTTON_CLASS}`).forEach((b) => {
      b.disabled = balanced;
      b.classList.toggle("disabled", balanced);
    });
  };

  const onClick = async (e: Event) => {
    const button = (e.target as Element).closest<HTMLButtonElement>(`.${BUTTON_CLASS}`);
    if (!button || busy) return;
    e.preventDefault();
    const state = readDialog(view, locale);
    const index = state ? state.splits.findIndex((s) => s.contains(button)) : -1;
    if (!state || index < 0) return;
    const next = assignRemainder(state.totalCents, state.amounts, index);
    if (next === null) return;
    busy = true;
    try {
      await writeSplit(view, locale, index, next);
    } finally {
      busy = false;
      refresh();
    }
  };

  const onFocusOut = async (e: Event) => {
    const leaving = e.target as Element;
    const entering = (e as FocusEvent).relatedTarget as Element | null;
    if (!leaving.matches?.(SELECTORS.amountInput) || busy) return;
    await nextFrame(); // let Lunch Money take the typed value first
    if (busy) return; // a ⚖ click (which blurred this box) is already writing
    const state = readDialog(view, locale);
    const fill = state && autoFill(state.totalCents, state.amounts);
    if (!state || !fill) return;
    // Never fill the box just emptied and left, or the box being moved into
    // (you're about to type there).
    const target = state.splits[fill.index];
    if (target.contains(leaving) || (entering && target.contains(entering))) return;
    busy = true;
    try {
      await writeSplit(view, locale, fill.index, fill.cents);
    } finally {
      busy = false;
      refresh();
    }
  };

  refresh();
  view.addEventListener("click", onClick);
  view.addEventListener("focusout", onFocusOut);
  view.addEventListener("input", refresh);
  // Splits added/removed, and Lunch Money's "left to split" changing (e.g. a sign toggle).
  let queued = false;
  const observer = new MutationObserver(() => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      refresh();
    });
  });
  observer.observe(view.closest(".modal") ?? view, { childList: true, subtree: true, characterData: true });
  return () => {
    observer.disconnect();
    view.removeEventListener("click", onClick);
    view.removeEventListener("focusout", onFocusOut);
    view.removeEventListener("input", refresh);
  };
}

const AssignRemainingBalance: React.FC = () => {
  useEffect(() => {
    const locale = document.documentElement.lang || navigator.language || "en-US";
    let current: { view: HTMLElement; cleanup: () => void } | null = null;
    let scheduled = false;

    // A cheap page-wide watch (child lists only) that just notices the split
    // dialog opening or closing; everything else is scoped to the dialog.
    const check = () => {
      scheduled = false;
      const view = document.querySelector<HTMLElement>(SELECTORS.view);
      if (view === current?.view) return;
      current?.cleanup();
      current = view ? { view, cleanup: setUp(view, locale) } : null;
    };
    const observer = new MutationObserver(() => {
      if (!scheduled) {
        scheduled = true;
        requestAnimationFrame(check);
      }
    });
    check();
    observer.observe(document.body, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      current?.cleanup();
    };
  }, []);

  return null;
};

export default AssignRemainingBalance;

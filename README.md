# Toolkit for Lunch Money

A Chrome extension that adds features to [Lunch Money](https://lunchmoney.app), inspired by [Toolkit for YNAB](https://github.com/toolkit-for-ynab/toolkit-for-ynab). Not affiliated with Lunch Money.

## Features

### Order itemizer (side panel)

Splits Amazon and Walmart card charges in Lunch Money by the items they paid for.

1. Click the toolbar button to open the side panel and paste a Lunch Money access token (Settings › Developers). The token is stored in this browser only.
2. Pick **Amazon** or **Walmart** and click **Read orders**. The extension reads your orders in your own signed-in tab: Amazon's *Your Payments › Transactions* page, or Walmart's *Purchase history*. If no tab is open, it opens one.
3. Each Lunch Money transaction that matches a retailer charge becomes a card listing its items. Every item carries its share of the charge, with tax, shipping and discounts included, so the item amounts add up to the charge to the cent.
4. Choose a category per item and click **Apply**.
   - If every item is in one category, the transaction just gets that category.
   - Otherwise the transaction is split, with one portion per category, and each portion's notes name its items.
   - **Undo** unsplits the transaction and puts back its original category and notes.

The extension remembers each item's category and suggests it next time, and a refund defaults to the category its item was bought under. Both are stored in this browser only.

Known limits:
- **Amazon** loads older charges only when you scroll its list. If the panel says it hasn't loaded far enough back, scroll the Amazon tab and read again.
- **Walmart** doesn't read an order's *Charge history* panel yet. Orders that Walmart charged in several pieces may not match until that is added.

### Split helpers (on Lunch Money)

- Auto-fills the remaining split balance, and adds a button to each split to assign the remainder to it.
- Makes the remaining amount easier to read in split views.

Turn these on or off in the extension's options.

## Setup

```
npm install
npm run build
```

Then open `chrome://extensions`, turn on Developer mode, click **Load unpacked**, and select `dist/`.

## Development

```
npm test            # every suite in tests/
LM_MOCK=1 npm test  # plus the Lunch Money client against mock.lunchmoney.dev (network)
npm run typecheck
npm run watch       # rebuild on change
```

- `src/shared/retailers/` holds the matching, item allocation, refund pairing, and the Amazon/Walmart parsers. These are ported unchanged from [Farlo](https://github.com/tj-tee/farlo-zbb) and are pure.
  - `src/shared/model.ts` and `src/shared/money.ts` supply the few types and helpers those modules import, so the ported files stay diffable against Farlo.
- `src/shared/lunchmoney/` holds the v2 API client (`api.ts`) and the pure adapter (`adapt.ts`).
  - `adapt.ts` is the only place the sign flips. Lunch Money uses positive for money out; the retailer modules use negative for money out.
- `src/readers/` holds the content scripts that read Amazon and Walmart in your tab.
  - `hook.ts` runs in the page's main world and copies only the JSON responses the parsers need.
- `src/sidepanel/` holds the itemizer UI. `apply.ts` contains the Lunch Money writes and undo.
- `src/content/` holds the split helpers on lunchmoney.app.

### Test fixtures are private

The Amazon and Walmart suites read real (redacted) captured pages from `tests/fixtures/`, which contain order numbers, card last-four digits and purchases. That folder is gitignored and must never be committed. Without it, those suites skip themselves; the other suites still run.

## License

MIT

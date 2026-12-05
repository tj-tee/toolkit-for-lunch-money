// Checks every text/background pairing in src/ui/lm.css against WCAG AA
// (4.5:1), in the light and dark themes. Run: node scripts/check-contrast.cjs
const fs = require("fs");
const path = require("path");

const css = fs.readFileSync(path.join(__dirname, "../src/ui/lm.css"), "utf8");

/** Hex tokens from the first `:root { … }` after `marker` (or from the start). */
function tokens(from) {
  const block = css.slice(from).match(/:root\s*\{([\s\S]*?)\n\s*\}/)[1];
  return Object.fromEntries(Array.from(block.matchAll(/--([\w-]+):\s*(#[0-9a-fA-F]{6})/g), (m) => [m[1], m[2]]));
}
const light = tokens(0);
const dark = { ...light, ...tokens(css.indexOf("prefers-color-scheme: dark")) };

const lum = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};

// [text, background]: every pairing the pages actually use.
const PAIRS = [
  ["text", "bg"], ["text", "surface"], ["text", "surface-2"],
  ["muted", "bg"], ["muted", "surface"], ["muted", "surface-2"],
  ["accent-ink", "surface"], ["accent-ink", "surface-2"], ["accent-ink", "accent-soft"],
  ["on-accent", "accent"], ["on-accent", "accent-hover"],
  ["ok", "ok-soft"], ["ok", "surface"],
  ["warn", "warn-soft"],
  ["danger", "danger-soft"], ["danger", "surface"],
];

let failures = 0;
for (const [name, theme] of [["light", light], ["dark", dark]]) {
  for (const [fg, bg] of PAIRS) {
    const r = ratio(theme[fg], theme[bg]);
    const ok = r >= 4.5;
    if (!ok) failures++;
    console.log(`${ok ? "ok  " : "FAIL"} ${name.padEnd(5)} ${fg.padEnd(10)} on ${bg.padEnd(11)} ${r.toFixed(2)}:1`);
  }
}
console.log(failures ? `\ncontrast: ${failures} pair(s) below 4.5:1` : "\ncontrast: every pair clears AA");
process.exit(failures ? 1 : 0);

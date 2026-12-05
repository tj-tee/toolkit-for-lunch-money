// Money and date helpers the retailer modules need (copied from Farlo's
// `calculations.ts`, behaviour unchanged).

/** Round to cents, nudging x.xx5 up consistently. */
export function roundMoney(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

/** `YYYY-MM-DD` plus `days` (negative goes back), in calendar days. */
export function addDays(from: string, days: number): string {
  const [y, m, d] = from.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d + days));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
}

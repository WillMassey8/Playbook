/**
 * Monthly equivalent of the yearly StoreKit displayPrice ("$49.99" -> "$4.17"),
 * keeping the store's currency symbol, position and decimal separator.
 * Falls back to "$4.17" when the price can't be parsed.
 */
export function monthlyFromYearly(yearly: string, fallback = "$4.17"): string {
  // "1,234.56" / "1.234,56" / "49.99" (two decimals) or "6,000" / "6000" (no decimals).
  const m = yearly.match(/(\d{1,3}(?:[.,\s\u00a0]\d{3})*|\d+)([.,])(\d{2})(?!\d)|\d{1,3}(?:[.,\s\u00a0]\d{3})+(?!\d)|\d+/);
  if (!m) return fallback;
  let monthly: string;
  if (m[2]) {
    const value = Number(m[1].replace(/[.,\s\u00a0]/g, "") + "." + m[3]);
    if (!isFinite(value) || value <= 0) return fallback;
    monthly = (Math.round((value / 12) * 100) / 100).toFixed(2).replace(".", m[2]);
  } else {
    const value = Number(m[0].replace(/[.,\s\u00a0]/g, ""));
    if (!isFinite(value) || value <= 0) return fallback;
    monthly = String(Math.round(value / 12));
  }
  return yearly.slice(0, m.index) + monthly + yearly.slice((m.index ?? 0) + m[0].length);
}


import { isCurrencyCode } from "./currencies";

/** Nonnegative decimal string: at most 14 integer digits and 4 fractional digits. */
export const AMOUNT_PATTERN = /^(0|[1-9]\d{0,13})(\.\d{1,4})?$/;

/** Nonnegative decimal string for NUMERIC(14,2) columns (paid_amount, estimated_amount): up to 12 integer and 2 fractional digits. */
export const PAID_AMOUNT_PATTERN = /^(0|[1-9]\d{0,11})(\.\d{1,2})?$/;

export type Money = { amount: string; currency: string };

export function isAmount(value: unknown): value is string {
  return typeof value === "string" && AMOUNT_PATTERN.test(value);
}

export function isMoney(value: unknown): value is Money {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return isAmount(v.amount) && isCurrencyCode(v.currency);
}

/**
 * Format an exact decimal string for display. Intl.NumberFormat accepts decimal
 * strings without converting them to binary floating point first.
 */
export function formatMoney(amount: string, currency: string, locale = "en-US"): string {
  try {
    // Whole amounts show no decimals ("$1,600"); otherwise show at least the currency's usual
    // minor digits so "12.5" reads "$12.50", and up to the 4 digits that are stored.
    const hasFraction = /\.\d*[1-9]/.test(amount);
    const minor =
      new Intl.NumberFormat(locale, { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
    return new Intl.NumberFormat(locale, {
      style: "currency",
      currency,
      minimumFractionDigits: hasFraction ? Math.min(minor, 4) : 0,
      maximumFractionDigits: 4,
    }).format(amount as unknown as number);
  } catch {
    return `${currency} ${amount}`;
  }
}

/** Normalize a stored NUMERIC(18,4) string like "620.0000" to "620". */
export function trimAmount(amount: string): string {
  if (!amount.includes(".")) return amount;
  const t = amount.replace(/0+$/, "").replace(/\.$/, "");
  return t === "" ? "0" : t;
}

/**
 * Exact nonnegative decimal string addition using BigInt (zero floating-point error).
 * Supports arbitrary fractional precision (e.g. `addExactDecimals("0.1", "0.2") === "0.3"`).
 */
export function addExactDecimals(a: string, b: string): string {
  const split = (s: string) => {
    const clean = s.trim();
    const dot = clean.indexOf(".");
    if (dot === -1) return { int: clean || "0", frac: "" };
    return { int: clean.slice(0, dot) || "0", frac: clean.slice(dot + 1) };
  };
  const pa = split(a);
  const pb = split(b);
  const scale = Math.max(pa.frac.length, pb.frac.length);
  const toScaled = (p: { int: string; frac: string }) => BigInt(`${p.int}${p.frac.padEnd(scale, "0")}`);
  const sum = toScaled(pa) + toScaled(pb);
  if (scale === 0) return sum.toString();
  const str = sum.toString().padStart(scale + 1, "0");
  const intPart = str.slice(0, str.length - scale);
  const fracPart = str.slice(str.length - scale);
  return trimAmount(`${intPart}.${fracPart}`);
}

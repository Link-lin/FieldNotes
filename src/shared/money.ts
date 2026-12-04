import { isCurrencyCode } from "./currencies";
import type {
  BudgetComparisonDTO,
  ConvertedBudgetComparisonDTO,
  ItemType,
  MoneyDTO,
  PaidByMemberTotalDTO,
  PaidTotalDTO,
  PlannedTotalDTO,
  PlanItemDTO,
  TripExchangeRateDTO,
  TripExpenseDTO,
  TripMemberSummaryDTO,
} from "./dto";

/** Nonnegative decimal string: at most 14 integer digits and 4 fractional digits. */
export const AMOUNT_PATTERN = /^(0|[1-9]\d{0,13})(\.\d{1,4})?$/;

/** Nonnegative decimal string for NUMERIC(14,2) columns (paid_amount, estimated_amount): up to 12 integer and 2 fractional digits. */
export const PAID_AMOUNT_PATTERN = /^(0|[1-9]\d{0,11})(\.\d{1,2})?$/;

/** Positive decimal exchange rate for NUMERIC(20,10): up to 10 integer and 10 fractional digits. */
export const RATE_PATTERN = /^(0|[1-9]\d{0,9})(\.\d{1,10})?$/;

export type Money = { amount: string; currency: string };

export function isAmount(value: unknown): value is string {
  return typeof value === "string" && AMOUNT_PATTERN.test(value);
}

export function isPositiveRate(value: unknown): value is string {
  return typeof value === "string" && RATE_PATTERN.test(value) && /[1-9]/.test(value);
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

function splitDecimal(s: string): { int: string; frac: string } {
  const clean = s.trim();
  const dot = clean.indexOf(".");
  if (dot === -1) return { int: clean || "0", frac: "" };
  return { int: clean.slice(0, dot) || "0", frac: clean.slice(dot + 1) };
}

function scaledBigInt(parts: { int: string; frac: string }, scale: number): bigint {
  return BigInt(`${parts.int}${parts.frac.padEnd(scale, "0")}`);
}

function formatScaled(value: bigint, scale: number): string {
  if (scale === 0) return value.toString();
  const str = value.toString().padStart(scale + 1, "0");
  const intPart = str.slice(0, str.length - scale);
  const fracPart = str.slice(str.length - scale);
  return trimAmount(`${intPart}.${fracPart}`);
}

/** Exact nonnegative decimal comparison (`-1` if `a < b`, `0` if equal, `1` if `a > b`). */
export function compareExactDecimals(a: string, b: string): -1 | 0 | 1 {
  const pa = splitDecimal(a);
  const pb = splitDecimal(b);
  const scale = Math.max(pa.frac.length, pb.frac.length);
  const va = scaledBigInt(pa, scale);
  const vb = scaledBigInt(pb, scale);
  return va < vb ? -1 : va > vb ? 1 : 0;
}

/** Exact nonnegative decimal addition using BigInt (zero floating-point error). */
export function addExactDecimals(a: string, b: string): string {
  const pa = splitDecimal(a);
  const pb = splitDecimal(b);
  const scale = Math.max(pa.frac.length, pb.frac.length);
  return formatScaled(scaledBigInt(pa, scale) + scaledBigInt(pb, scale), scale);
}

/** Exact nonnegative `|a - b|` plus comparison (`cmp = compareExactDecimals(a, b)`). */
export function absDiffExactDecimals(a: string, b: string): { diff: string; cmp: -1 | 0 | 1 } {
  const pa = splitDecimal(a);
  const pb = splitDecimal(b);
  const scale = Math.max(pa.frac.length, pb.frac.length);
  const va = scaledBigInt(pa, scale);
  const vb = scaledBigInt(pb, scale);
  if (va === vb) return { diff: "0", cmp: 0 };
  if (va > vb) return { diff: formatScaled(va - vb, scale), cmp: 1 };
  return { diff: formatScaled(vb - va, scale), cmp: -1 };
}

/** BUDGET-6: exact decimal planned totals per currency (ascending) and item type (descending by amount). */
export function plannedTotalsOf(items: readonly PlanItemDTO[]): PlannedTotalDTO[] {
  const byCurrency = new Map<
    string,
    { total: string; priceCount: number; unverifiedCount: number; byType: Map<ItemType, string> }
  >();
  for (const item of items) {
    const price = item.plannedPrice;
    if (!price) continue;
    let bucket = byCurrency.get(price.currency);
    if (!bucket) {
      bucket = { total: "0", priceCount: 0, unverifiedCount: 0, byType: new Map() };
      byCurrency.set(price.currency, bucket);
    }
    bucket.total = addExactDecimals(bucket.total, price.amount);
    bucket.priceCount += 1;
    if (price.source === "ai") bucket.unverifiedCount += 1;
    const prevType = bucket.byType.get(item.type);
    bucket.byType.set(item.type, prevType ? addExactDecimals(prevType, price.amount) : trimAmount(price.amount));
  }
  return [...byCurrency.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([currency, bucket]) => ({
      currency,
      total: bucket.total,
      priceCount: bucket.priceCount,
      unverifiedCount: bucket.unverifiedCount,
      byType: [...bucket.byType.entries()]
        .map(([type, amount]) => ({ type, amount }))
        .sort((a, b) => compareExactDecimals(b.amount, a.amount) || (a.type < b.type ? -1 : a.type > b.type ? 1 : 0)),
    }));
}

/** BUDGET-7: exact decimal planned-vs-budget comparison in the budget's own currency only. */
export function budgetComparisonOf(
  budget: MoneyDTO | null,
  plannedTotals: readonly PlannedTotalDTO[],
): BudgetComparisonDTO | null {
  if (!budget) return null;
  const budgetAmount = trimAmount(budget.amount);
  const match = plannedTotals.find((t) => t.currency === budget.currency);
  const planned = match ? trimAmount(match.total) : "0";
  const { diff, cmp } = absDiffExactDecimals(planned, budgetAmount);
  return {
    currency: budget.currency,
    budget: budgetAmount,
    planned,
    remaining: diff,
    over: cmp > 0,
  };
}

/** BUDGET-8 / M13: exact decimal paid totals grouped strictly by paid currency (items + standalone expenses). */
export function paidTotalsOf(items: readonly PlanItemDTO[], expenses: readonly TripExpenseDTO[] = []): PaidTotalDTO[] {
  const byCurrency = new Map<string, { total: string; paidCount: number }>();
  const add = (currency: string, amount: string) => {
    const prev = byCurrency.get(currency);
    if (prev) {
      prev.total = addExactDecimals(prev.total, amount);
      prev.paidCount += 1;
    } else {
      byCurrency.set(currency, { total: trimAmount(amount), paidCount: 1 });
    }
  };
  for (const item of items) {
    if (item.paidPrice) add(item.paidPrice.currency, item.paidPrice.amount);
  }
  for (const expense of expenses) {
    add(expense.currency, expense.amount);
  }
  return [...byCurrency.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([currency, v]) => ({ currency, total: v.total, paidCount: v.paidCount }));
}

const UNASSIGNED_KEY = "__unassigned__";

/**
 * M13: exact decimal paid totals grouped by collaborator (`paidByUserId ?? null`) and currency,
 * with optional display-only converted total in `budget.currency` when rates cover target currencies.
 */
export function paidByMemberOf(
  items: readonly PlanItemDTO[],
  expenses: readonly TripExpenseDTO[],
  members: readonly TripMemberSummaryDTO[],
  exchangeRates: readonly TripExchangeRateDTO[] = [],
  budget: MoneyDTO | null = null,
): PaidByMemberTotalDTO[] {
  const buckets = new Map<string, Map<string, { total: string; count: number }>>();
  const record = (userId: string | null | undefined, currency: string, amount: string) => {
    const key = userId ?? UNASSIGNED_KEY;
    let byCurrency = buckets.get(key);
    if (!byCurrency) {
      byCurrency = new Map();
      buckets.set(key, byCurrency);
    }
    const prev = byCurrency.get(currency);
    if (prev) {
      prev.total = addExactDecimals(prev.total, amount);
      prev.count += 1;
    } else {
      byCurrency.set(currency, { total: trimAmount(amount), count: 1 });
    }
  };

  for (const item of items) {
    if (item.paidPrice) {
      record(item.paidPrice.paidByUserId ?? null, item.paidPrice.currency, item.paidPrice.amount);
    }
  }
  for (const expense of expenses) {
    record(expense.paidByUserId ?? null, expense.currency, expense.amount);
  }

  const memberIndex = new Map<string, { name: string; order: number }>();
  members.forEach((m, idx) => memberIndex.set(m.id, { name: m.name, order: idx }));

  const rateMap = new Map<string, string>();
  if (budget) {
    for (const r of exchangeRates) {
      if (r.toCurrency === budget.currency) {
        rateMap.set(r.fromCurrency, r.rate);
      }
    }
  }

  const sortAscii = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  const minorDigits = budget ? currencyMinorDigits(budget.currency) : 2;

  const entries: Array<{ sortKind: number; order: number; key: string; dto: PaidByMemberTotalDTO }> = [];
  for (const [key, byCurrency] of buckets.entries()) {
    const userId = key === UNASSIGNED_KEY ? null : key;
    const memberInfo = userId ? memberIndex.get(userId) : undefined;
    const name = userId === null ? "Unassigned" : (memberInfo?.name ?? "Former member");
    const totals = [...byCurrency.entries()]
      .sort(([a], [b]) => sortAscii(a, b))
      .map(([currency, v]) => ({ currency, total: v.total, count: v.count }));

    let convertedTotal: string | null = null;
    let convertedCurrency: string | null = null;
    const missingSet = new Set<string>();

    if (budget) {
      let running = "0";
      let includedAny = false;
      for (const t of totals) {
        if (t.currency === budget.currency) {
          running = addExactDecimals(running, t.total);
          includedAny = true;
        } else {
          const rate = rateMap.get(t.currency);
          if (rate !== undefined) {
            running = addExactDecimals(running, convertExactDecimal(t.total, rate, minorDigits));
            includedAny = true;
          } else {
            missingSet.add(t.currency);
          }
        }
      }
      if (rateMap.size > 0 && includedAny) {
        convertedTotal = running;
        convertedCurrency = budget.currency;
      }
    }

    const sortKind = userId === null ? 2 : memberInfo ? 0 : 1;
    const order = memberInfo?.order ?? 0;

    entries.push({
      sortKind,
      order,
      key,
      dto: {
        userId,
        name,
        totals,
        convertedTotal,
        convertedCurrency,
        missingCurrencies: [...missingSet].sort(sortAscii),
      },
    });
  }

  entries.sort((a, b) => a.sortKind - b.sortKind || a.order - b.order || sortAscii(a.key, b.key));
  return entries.map((e) => e.dto);
}

/** Standard minor fractional digits for `currency` (clamped to `0..4`). */
export function currencyMinorDigits(currency: string): number {
  try {
    const digits = new Intl.NumberFormat("en-US", { style: "currency", currency }).resolvedOptions()
      .maximumFractionDigits;
    if (typeof digits !== "number" || !Number.isFinite(digits)) return 2;
    return Math.min(4, Math.max(0, Math.trunc(digits)));
  } catch {
    return 2;
  }
}

/**
 * Exact BigInt scaled multiplication of nonnegative decimals `amount * rate`,
 * rounded half-up (`remainder * 2n >= divisor`) to `targetFractionDigits` and normalized.
 */
export function convertExactDecimal(amount: string, rate: string, targetFractionDigits: number): string {
  const digits = Math.max(0, Math.trunc(targetFractionDigits));
  const pa = splitDecimal(amount);
  const pr = splitDecimal(rate);
  const va = BigInt(`${pa.int}${pa.frac}`);
  const vr = BigInt(`${pr.int}${pr.frac}`);
  const product = va * vr;
  const totalScale = pa.frac.length + pr.frac.length;

  if (totalScale <= digits) {
    return formatScaled(product, totalScale);
  }

  const divisor = 10n ** BigInt(totalScale - digits);
  let quotient = product / divisor;
  const remainder = product % divisor;
  if (remainder * 2n >= divisor) {
    quotient += 1n;
  }
  return formatScaled(quotient, digits);
}

/**
 * BUDGET-10: display-only converted budget comparison using per-trip rates into `budget.currency`.
 * Returns `null` when `!budget` or when no foreign currency appears in `plannedTotals`, `paidTotals`,
 * or `exchangeRates` targeting `budget.currency`.
 */
export function convertedBudgetComparisonOf(
  budget: MoneyDTO | null,
  plannedTotals: readonly PlannedTotalDTO[],
  paidTotals: readonly PaidTotalDTO[],
  exchangeRates: readonly TripExchangeRateDTO[],
): ConvertedBudgetComparisonDTO | null {
  if (!budget) return null;

  const hasForeign =
    plannedTotals.some((p) => p.currency !== budget.currency) ||
    paidTotals.some((p) => p.currency !== budget.currency) ||
    exchangeRates.some((r) => r.toCurrency === budget.currency && r.fromCurrency !== budget.currency);
  if (!hasForeign) return null;

  const rateMap = new Map<string, string>();
  for (const r of exchangeRates) {
    if (r.toCurrency === budget.currency) {
      rateMap.set(r.fromCurrency, r.rate);
    }
  }

  const minorDigits = currencyMinorDigits(budget.currency);
  let convertedPlanned = "0";
  let convertedPaid = "0";
  let unverifiedCount = 0;
  const convertedSet = new Set<string>();
  const missingSet = new Set<string>();

  for (const p of plannedTotals) {
    if (p.currency === budget.currency) {
      convertedPlanned = addExactDecimals(convertedPlanned, p.total);
      unverifiedCount += p.unverifiedCount;
    } else {
      const rate = rateMap.get(p.currency);
      if (rate !== undefined) {
        convertedPlanned = addExactDecimals(convertedPlanned, convertExactDecimal(p.total, rate, minorDigits));
        unverifiedCount += p.unverifiedCount;
        convertedSet.add(p.currency);
      } else {
        missingSet.add(p.currency);
      }
    }
  }

  for (const p of paidTotals) {
    if (p.currency === budget.currency) {
      convertedPaid = addExactDecimals(convertedPaid, p.total);
    } else {
      const rate = rateMap.get(p.currency);
      if (rate !== undefined) {
        convertedPaid = addExactDecimals(convertedPaid, convertExactDecimal(p.total, rate, minorDigits));
        convertedSet.add(p.currency);
      } else {
        missingSet.add(p.currency);
      }
    }
  }

  const budgetAmount = trimAmount(budget.amount);
  const { diff, cmp } = absDiffExactDecimals(convertedPlanned, budgetAmount);
  const sortAscii = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

  return {
    currency: budget.currency,
    budget: budgetAmount,
    convertedPlanned,
    convertedPaid,
    remaining: diff,
    over: cmp > 0,
    unverifiedCount,
    convertedCurrencies: [...convertedSet].sort(sortAscii),
    missingCurrencies: [...missingSet].sort(sortAscii),
  };
}

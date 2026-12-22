import { isCurrencyCode } from "./currencies";
import type * as dto from "./dto";
import { isInPlan } from "./outcome";

export const AMOUNT_PATTERN = /^(0|[1-9]\d{0,13})(\.\d{1,4})?$/;
export const PAID_AMOUNT_PATTERN = /^(0|[1-9]\d{0,11})(\.\d{1,2})?$/;
export const RATE_PATTERN = /^(0|[1-9]\d{0,9})(\.\d{1,10})?$/;

export type Money = { amount: string; currency: string };
export const isAmount = (v: unknown): v is string => typeof v === "string" && AMOUNT_PATTERN.test(v);
export const isPositiveRate = (v: unknown): v is string =>
  typeof v === "string" && RATE_PATTERN.test(v) && /[1-9]/.test(v);
export const isMoney = (v: unknown): v is Money =>
  Boolean(
    v &&
    typeof v === "object" &&
    isAmount((v as Record<string, unknown>).amount) &&
    isCurrencyCode((v as Record<string, unknown>).currency),
  );

const sortAscii = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Format an exact decimal string for display without floating point conversion. */
export function formatMoney(amount: string, currency: string, locale = "en-US"): string {
  try {
    const minor =
      new Intl.NumberFormat(locale, { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
    return new Intl.NumberFormat(locale, {
      style: "currency",
      currency,
      minimumFractionDigits: /\.\d*[1-9]/.test(amount) ? Math.min(minor, 4) : 0,
      maximumFractionDigits: 4,
    }).format(amount as unknown as number);
  } catch {
    return `${currency} ${amount}`;
  }
}

/** Normalize a stored NUMERIC(18,4) string like "620.0000" to "620". */
export function trimAmount(amount: string): string {
  if (!amount.includes(".")) return amount;
  return amount.replace(/0+$/, "").replace(/\.$/, "") || "0";
}

function splitDecimal(s: string): { int: string; frac: string } {
  const clean = s.trim();
  const dot = clean.indexOf(".");
  return dot === -1 ? { int: clean || "0", frac: "" } : { int: clean.slice(0, dot) || "0", frac: clean.slice(dot + 1) };
}

function formatScaled(value: bigint, scale: number): string {
  if (scale === 0) return value.toString();
  const str = value.toString().padStart(scale + 1, "0");
  return trimAmount(`${str.slice(0, str.length - scale)}.${str.slice(str.length - scale)}`);
}

function alignDecimals(a: string, b: string): [bigint, bigint, number] {
  const [pa, pb] = [splitDecimal(a), splitDecimal(b)];
  const scale = Math.max(pa.frac.length, pb.frac.length);
  return [BigInt(`${pa.int}${pa.frac.padEnd(scale, "0")}`), BigInt(`${pb.int}${pb.frac.padEnd(scale, "0")}`), scale];
}

export function compareExactDecimals(a: string, b: string): -1 | 0 | 1 {
  const [va, vb] = alignDecimals(a, b);
  return va < vb ? -1 : va > vb ? 1 : 0;
}

export function addExactDecimals(a: string, b: string): string {
  const [va, vb, scale] = alignDecimals(a, b);
  return formatScaled(va + vb, scale);
}

export function absDiffExactDecimals(a: string, b: string): { diff: string; cmp: -1 | 0 | 1 } {
  const [va, vb, scale] = alignDecimals(a, b);
  if (va === vb) return { diff: "0", cmp: 0 };
  return va > vb ? { diff: formatScaled(va - vb, scale), cmp: 1 } : { diff: formatScaled(vb - va, scale), cmp: -1 };
}

export function plannedTotalsOf(items: readonly dto.PlanItemDTO[]): dto.PlannedTotalDTO[] {
  const byCur = new Map<
    string,
    { total: string; priceCount: number; unverifiedCount: number; byType: Map<dto.ItemType, string> }
  >();
  for (const item of items) {
    const price = item.plannedPrice;
    if (!price || (!isInPlan(item) && !item.paidPrice)) continue;
    let b = byCur.get(price.currency);
    if (!b) byCur.set(price.currency, (b = { total: "0", priceCount: 0, unverifiedCount: 0, byType: new Map() }));
    b.total = addExactDecimals(b.total, price.amount);
    b.priceCount += 1;
    if (price.source === "ai") b.unverifiedCount += 1;
    const prev = b.byType.get(item.type);
    b.byType.set(item.type, prev ? addExactDecimals(prev, price.amount) : trimAmount(price.amount));
  }
  return [...byCur.entries()]
    .sort(([a], [b]) => sortAscii(a, b))
    .map(([currency, b]) => ({
      currency,
      total: b.total,
      priceCount: b.priceCount,
      unverifiedCount: b.unverifiedCount,
      byType: [...b.byType.entries()]
        .map(([type, amount]) => ({ type, amount }))
        .sort((a, c) => compareExactDecimals(c.amount, a.amount) || sortAscii(a.type, c.type)),
    }));
}

export function budgetComparisonOf(
  budget: dto.MoneyDTO | null,
  plannedTotals: readonly dto.PlannedTotalDTO[],
): dto.BudgetComparisonDTO | null {
  if (!budget) return null;
  const budgetAmount = trimAmount(budget.amount);
  const match = plannedTotals.find((t) => t.currency === budget.currency);
  const planned = match ? trimAmount(match.total) : "0";
  const { diff, cmp } = absDiffExactDecimals(planned, budgetAmount);
  return { currency: budget.currency, budget: budgetAmount, planned, remaining: diff, over: cmp > 0 };
}

function recordPaidBucket(byCur: Map<string, { total: string; count: number }>, currency: string, amount: string) {
  const prev = byCur.get(currency);
  if (prev) [prev.total, prev.count] = [addExactDecimals(prev.total, amount), prev.count + 1];
  else byCur.set(currency, { total: trimAmount(amount), count: 1 });
}

export function paidTotalsOf(
  items: readonly dto.PlanItemDTO[],
  expenses: readonly dto.TripExpenseDTO[] = [],
): dto.PaidTotalDTO[] {
  const byCur = new Map<string, { total: string; count: number }>();
  for (const i of items) if (i.paidPrice) recordPaidBucket(byCur, i.paidPrice.currency, i.paidPrice.amount);
  for (const e of expenses) recordPaidBucket(byCur, e.currency, e.amount);
  return [...byCur.entries()]
    .sort(([a], [b]) => sortAscii(a, b))
    .map(([currency, v]) => ({ currency, total: v.total, paidCount: v.count }));
}

function buildRateLookup(exchangeRates: readonly dto.TripExchangeRateDTO[], targetCurrency: string | null) {
  const map = new Map<string, string>();
  if (targetCurrency)
    for (const r of exchangeRates) if (r.toCurrency === targetCurrency) map.set(r.fromCurrency, r.rate);
  return map;
}

function convertCurrencyTotals(
  items: ReadonlyArray<{ currency: string; total: string }>,
  targetCurrency: string,
  rateMap: ReadonlyMap<string, string>,
  minorDigits: number,
  convertedSet: Set<string>,
  missingSet: Set<string>,
  onIncluded?: (index: number) => void,
) {
  let [converted, includedAny] = ["0", false];
  items.forEach((t, idx) => {
    if (t.currency === targetCurrency) {
      converted = addExactDecimals(converted, t.total);
      includedAny = true;
      onIncluded?.(idx);
    } else {
      const rate = rateMap.get(t.currency);
      if (rate !== undefined) {
        converted = addExactDecimals(converted, convertExactDecimal(t.total, rate, minorDigits));
        includedAny = true;
        convertedSet.add(t.currency);
        onIncluded?.(idx);
      } else missingSet.add(t.currency);
    }
  });
  return { converted, includedAny };
}

export function paidByMemberOf(
  items: readonly dto.PlanItemDTO[],
  expenses: readonly dto.TripExpenseDTO[],
  members: readonly dto.TripMemberSummaryDTO[],
  exchangeRates: readonly dto.TripExchangeRateDTO[] = [],
  budget: dto.MoneyDTO | null = null,
): dto.PaidByMemberTotalDTO[] {
  const UNASSIGNED = "__unassigned__";
  const buckets = new Map<string, Map<string, { total: string; count: number }>>();
  const record = (userId: string | null | undefined, currency: string, amount: string) => {
    const key = userId ?? UNASSIGNED;
    let byCur = buckets.get(key);
    if (!byCur) buckets.set(key, (byCur = new Map()));
    recordPaidBucket(byCur, currency, amount);
  };
  for (const i of items)
    if (i.paidPrice) record(i.paidPrice.paidByUserId ?? null, i.paidPrice.currency, i.paidPrice.amount);
  for (const e of expenses) record(e.paidByUserId ?? null, e.currency, e.amount);

  const memberIndex = new Map(members.map((m, order) => [m.id, { name: m.name, order }]));
  const rateMap = buildRateLookup(exchangeRates, budget?.currency ?? null);
  const minorDigits = budget ? currencyMinorDigits(budget.currency) : 2;

  return [...buckets.entries()]
    .map(([key, byCur]) => {
      const userId = key === UNASSIGNED ? null : key;
      const info = userId ? memberIndex.get(userId) : undefined;
      const totals = [...byCur.entries()]
        .sort(([a], [b]) => sortAscii(a, b))
        .map(([currency, v]) => ({ currency, ...v }));
      const missing = new Set<string>();
      const res = budget
        ? convertCurrencyTotals(totals, budget.currency, rateMap, minorDigits, new Set(), missing)
        : null;
      const hasConv = Boolean(budget && rateMap.size > 0 && res?.includedAny);
      return {
        sortKind: userId === null ? 2 : info ? 0 : 1,
        order: info?.order ?? 0,
        key,
        dto: {
          userId,
          name: userId === null ? "Unassigned" : (info?.name ?? "Former member"),
          totals,
          convertedTotal: hasConv ? res!.converted : null,
          convertedCurrency: hasConv ? budget!.currency : null,
          missingCurrencies: [...missing].sort(sortAscii),
        },
      };
    })
    .sort((a, b) => a.sortKind - b.sortKind || a.order - b.order || sortAscii(a.key, b.key))
    .map((e) => e.dto);
}

export function currencyMinorDigits(currency: string): number {
  try {
    const d = new Intl.NumberFormat("en-US", { style: "currency", currency }).resolvedOptions().maximumFractionDigits;
    return typeof d === "number" && Number.isFinite(d) ? Math.min(4, Math.max(0, Math.trunc(d))) : 2;
  } catch {
    return 2;
  }
}

export function convertExactDecimal(amount: string, rate: string, targetFractionDigits: number): string {
  const digits = Math.max(0, Math.trunc(targetFractionDigits));
  const [pa, pr] = [splitDecimal(amount), splitDecimal(rate)];
  const product = BigInt(`${pa.int}${pa.frac}`) * BigInt(`${pr.int}${pr.frac}`);
  const totalScale = pa.frac.length + pr.frac.length;
  if (totalScale <= digits) return formatScaled(product, totalScale);

  const divisor = 10n ** BigInt(totalScale - digits);
  let quotient = product / divisor;
  if ((product % divisor) * 2n >= divisor) quotient += 1n;
  return formatScaled(quotient, digits);
}

export function convertedBudgetComparisonOf(
  budget: dto.MoneyDTO | null,
  plannedTotals: readonly dto.PlannedTotalDTO[],
  paidTotals: readonly dto.PaidTotalDTO[],
  exchangeRates: readonly dto.TripExchangeRateDTO[],
): dto.ConvertedBudgetComparisonDTO | null {
  if (!budget) return null;
  const hasForeign =
    plannedTotals.some((p) => p.currency !== budget.currency) ||
    paidTotals.some((p) => p.currency !== budget.currency) ||
    exchangeRates.some((r) => r.toCurrency === budget.currency && r.fromCurrency !== budget.currency);
  if (!hasForeign) return null;

  const rateMap = buildRateLookup(exchangeRates, budget.currency);
  const minorDigits = currencyMinorDigits(budget.currency);
  const [convertedSet, missingSet] = [new Set<string>(), new Set<string>()];
  let unverifiedCount = 0;

  const { converted: convertedPlanned } = convertCurrencyTotals(
    plannedTotals,
    budget.currency,
    rateMap,
    minorDigits,
    convertedSet,
    missingSet,
    (i) => {
      unverifiedCount += plannedTotals[i]!.unverifiedCount;
    },
  );
  const { converted: convertedPaid } = convertCurrencyTotals(
    paidTotals,
    budget.currency,
    rateMap,
    minorDigits,
    convertedSet,
    missingSet,
  );
  const budgetAmount = trimAmount(budget.amount);
  const { diff, cmp } = absDiffExactDecimals(convertedPlanned, budgetAmount);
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

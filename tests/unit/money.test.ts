import { describe, expect, it } from "vitest";
import type { PlanItemDTO } from "@/shared/dto";
import { budgetComparisonOf, formatMoney, isAmount, plannedTotalsOf, trimAmount } from "@/shared/money";
import { isCurrencyCode } from "@/shared/currencies";

describe("money", () => {
  it("accepts nonnegative decimal strings with at most 14+4 digits", () => {
    expect(isAmount("0")).toBe(true);
    expect(isAmount("99999999999999.9999")).toBe(true);
    expect(isAmount("100000000000000")).toBe(false);
    expect(isAmount("1.23456")).toBe(false);
    expect(isAmount("-1")).toBe(false);
    expect(isAmount("01")).toBe(false);
    expect(isAmount(12)).toBe(false);
  });
  it("accepts only real ISO 4217 codes", () => {
    expect(isCurrencyCode("JPY")).toBe(true);
    expect(isCurrencyCode("EUR")).toBe(true);
    expect(isCurrencyCode("ABC")).toBe(false);
    expect(isCurrencyCode("QQQ")).toBe(false);
    expect(isCurrencyCode("usd")).toBe(false);
  });
  it("formats exact decimal strings without float rounding", () => {
    expect(formatMoney("99999999999999.9999", "USD")).toBe("$99,999,999,999,999.9999");
    expect(formatMoney("48000", "JPY")).toBe("¥48,000");
    expect(trimAmount("620.0000")).toBe("620");
    expect(trimAmount("0.3000")).toBe("0.3");
    expect(trimAmount("0.0000")).toBe("0");
  });
});

import { fmtDay, fmtMonth, fmtShort } from "@/lib/format";
describe("date labels", () => {
  it("are identical on server and client and never shift by zone", () => {
    expect(fmtDay("2026-11-15")).toBe("Sun 15 Nov");
    expect(fmtShort("2027-01-01")).toBe("1 Jan");
    expect(fmtMonth("2026-09-26")).toBe("SEP");
  });
});

describe("formatMoney keeps minor units when there is a fraction", () => {
  it("pads to the currency's usual digits", () => {
    expect(formatMoney("12.5", "USD")).toBe("$12.50");
    expect(formatMoney("12.5000", "USD")).toBe("$12.50");
    expect(formatMoney("1600", "USD")).toBe("$1,600");
    expect(formatMoney("1600.0000", "USD")).toBe("$1,600");
    expect(formatMoney("12.345", "USD")).toBe("$12.345");
    expect(formatMoney("52200", "JPY")).toBe("¥52,200");
  });
});

function itemWithPrice(type: PlanItemDTO["type"], plannedPrice: PlanItemDTO["plannedPrice"]): PlanItemDTO {
  return {
    id: "item-1",
    version: 1,
    type,
    title: "Test",
    source: "manual",
    reviewedAt: null,
    outcome: null,
    location: null,
    notes: null,
    links: [],
    mapUrl: null,
    mapProvider: null,
    coordinates: null,
    bookingStatus: "not_required",
    bookingDueDate: null,
    bookingDueState: null,
    plannedPrice,
    paidPrice: null,
    confirmationRef: null,
    localDate: null,
    localTime: null,
    timeZone: null,
    timeDisambiguation: null,
    durationMinutes: null,
    timelineDate: null,
    sortInstant: null,
    flightDetails: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

describe("plannedTotalsOf and budgetComparisonOf", () => {
  it("groups exact 4-decimal sums per currency sorted ascending and sorts byType descending", () => {
    const items: PlanItemDTO[] = [
      itemWithPrice("activity", { amount: "0.1000", currency: "USD", label: "estimate", source: "ai" }),
      itemWithPrice("meal", { amount: "0.2000", currency: "USD", label: "quote", source: "owner" }),
      itemWithPrice("lodging", { amount: "48000", currency: "JPY", label: "estimate", source: "ai" }),
      itemWithPrice("flight", { amount: "3499.7", currency: "USD", label: "quote", source: "owner" }),
      itemWithPrice("activity", { amount: "10.0001", currency: "USD", label: "estimate", source: "ai" }),
      itemWithPrice("other", null),
    ];

    const totals = plannedTotalsOf(items);
    expect(totals.map((t) => t.currency)).toEqual(["JPY", "USD"]);

    const jpy = totals[0]!;
    expect(jpy).toEqual({
      currency: "JPY",
      total: "48000",
      priceCount: 1,
      unverifiedCount: 1,
      byType: [{ type: "lodging", amount: "48000" }],
    });

    const usd = totals[1]!;
    expect(usd).toEqual({
      currency: "USD",
      total: "3510.0001",
      priceCount: 4,
      unverifiedCount: 2,
      byType: [
        { type: "flight", amount: "3499.7" },
        { type: "activity", amount: "10.1001" },
        { type: "meal", amount: "0.2" },
      ],
    });
  });

  it("compares planned totals to the budget in its own currency using exact decimal math", () => {
    const totals = plannedTotalsOf([
      itemWithPrice("activity", { amount: "3500.0001", currency: "USD", label: "estimate", source: "ai" }),
      itemWithPrice("lodging", { amount: "48000", currency: "JPY", label: "quote", source: "owner" }),
    ]);

    expect(budgetComparisonOf(null, totals)).toBeNull();
    expect(budgetComparisonOf({ amount: "3500.0001", currency: "USD" }, totals)).toEqual({
      currency: "USD",
      budget: "3500.0001",
      planned: "3500.0001",
      remaining: "0",
      over: false,
    });
    expect(budgetComparisonOf({ amount: "3500", currency: "USD" }, totals)).toEqual({
      currency: "USD",
      budget: "3500",
      planned: "3500.0001",
      remaining: "0.0001",
      over: true,
    });
    expect(budgetComparisonOf({ amount: "4000", currency: "USD" }, totals)).toEqual({
      currency: "USD",
      budget: "4000",
      planned: "3500.0001",
      remaining: "499.9999",
      over: false,
    });
    expect(budgetComparisonOf({ amount: "0", currency: "EUR" }, totals)).toEqual({
      currency: "EUR",
      budget: "0",
      planned: "0",
      remaining: "0",
      over: false,
    });
    expect(budgetComparisonOf({ amount: "0", currency: "USD" }, totals)).toEqual({
      currency: "USD",
      budget: "0",
      planned: "3500.0001",
      remaining: "3500.0001",
      over: true,
    });
  });
});

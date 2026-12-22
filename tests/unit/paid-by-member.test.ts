import { describe, expect, it } from "vitest";
import type { PlanItemDTO, TripExchangeRateDTO, TripExpenseDTO, TripMemberSummaryDTO } from "@/shared/dto";
import { paidByMemberOf, paidTotalsOf } from "@/shared/money";

function makeItem(id: string, paidPrice: PlanItemDTO["paidPrice"]): PlanItemDTO {
  return {
    id,
    version: 1,
    type: "activity",
    title: `Item ${id}`,
    source: "manual",
    reviewedAt: null,
    outcome: null,
    location: null,
    notes: null,
    links: [],
    mapUrl: null,
    mapProvider: null,
    coordinates: null,
    bookingStatus: "booked",
    bookingDueDate: null,
    bookingDueState: null,
    plannedPrice: null,
    paidPrice,
    confirmationRef: null,
    localDate: "2026-11-15",
    localTime: "10:00",
    timeZone: null,
    timeDisambiguation: null,
    durationMinutes: 60,
    timelineDate: "2026-11-15",
    sortInstant: null,
    flightDetails: null,
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
  };
}

function makeExpense(id: string, amount: string, currency: string, paidByUserId: string | null): TripExpenseDTO {
  return {
    id,
    title: `Expense ${id}`,
    category: "other",
    amount,
    currency,
    expenseDate: "2026-11-15",
    paidByUserId,
    notes: null,
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
  };
}

const MEMBERS: TripMemberSummaryDTO[] = [
  { id: "u-owner", name: "Link", role: "owner" },
  { id: "u-editor", name: "Sam", role: "editor" },
];

describe("paidTotalsOf & paidByMemberOf (M13)", () => {
  it("combines paid plan items and standalone expenses per currency with exact BigInt math", () => {
    const items = [
      makeItem("i1", { amount: "0.10", currency: "USD", paidDate: "2026-11-01", paidByUserId: "u-owner" }),
      makeItem("i2", { amount: "100.00", currency: "EUR", paidDate: "2026-11-02", paidByUserId: null }),
      makeItem("i3", null),
    ];
    const expenses = [makeExpense("e1", "0.20", "USD", "u-owner"), makeExpense("e2", "50.55", "EUR", "u-editor")];

    expect(paidTotalsOf(items, expenses)).toEqual([
      { currency: "EUR", total: "150.55", paidCount: 2 },
      { currency: "USD", total: "0.3", paidCount: 2 },
    ]);
  });

  it("groups payments by member, resolves Unassigned and Former member, and computes FX totals", () => {
    const items = [
      makeItem("i1", { amount: "100.00", currency: "USD", paidDate: "2026-11-01", paidByUserId: "u-owner" }),
      makeItem("i2", { amount: "25.00", currency: "USD", paidDate: "2026-11-02", paidByUserId: null }),
      makeItem("i3", { amount: "5000", currency: "JPY", paidDate: "2026-11-03", paidByUserId: "u-former" }),
    ];
    const expenses = [
      makeExpense("e1", "50.00", "EUR", "u-owner"),
      makeExpense("e2", "30.00", "EUR", "u-editor"),
      makeExpense("e3", "10.00", "GBP", "u-editor"),
    ];
    const rates: TripExchangeRateDTO[] = [
      {
        fromCurrency: "EUR",
        toCurrency: "USD",
        rate: "1.1",
        source: "manual",
        fetchedAt: null,
        updatedAt: "2026-11-01T00:00:00.000Z",
      },
    ];
    const budget = { amount: "1000", currency: "USD" };

    expect(paidByMemberOf(items, expenses, MEMBERS, rates, budget)).toEqual([
      {
        userId: "u-owner",
        name: "Link",
        totals: [
          { currency: "EUR", total: "50", count: 1 },
          { currency: "USD", total: "100", count: 1 },
        ],
        convertedTotal: "155",
        convertedCurrency: "USD",
        missingCurrencies: [],
      },
      {
        userId: "u-editor",
        name: "Sam",
        totals: [
          { currency: "EUR", total: "30", count: 1 },
          { currency: "GBP", total: "10", count: 1 },
        ],
        convertedTotal: "33",
        convertedCurrency: "USD",
        missingCurrencies: ["GBP"],
      },
      {
        userId: "u-former",
        name: "Former member",
        totals: [{ currency: "JPY", total: "5000", count: 1 }],
        convertedTotal: null,
        convertedCurrency: null,
        missingCurrencies: ["JPY"],
      },
      {
        userId: null,
        name: "Unassigned",
        totals: [{ currency: "USD", total: "25", count: 1 }],
        convertedTotal: "25",
        convertedCurrency: "USD",
        missingCurrencies: [],
      },
    ]);
  });

  it("omits converted totals when no budget or no FX rates target budget.currency", () => {
    const expenses = [makeExpense("e1", "40", "EUR", "u-owner")];
    expect(paidByMemberOf([], expenses, MEMBERS, [], null)).toEqual([
      {
        userId: "u-owner",
        name: "Link",
        totals: [{ currency: "EUR", total: "40", count: 1 }],
        convertedTotal: null,
        convertedCurrency: null,
        missingCurrencies: [],
      },
    ]);
    expect(paidByMemberOf([], expenses, MEMBERS, [], { amount: "500", currency: "USD" })).toEqual([
      {
        userId: "u-owner",
        name: "Link",
        totals: [{ currency: "EUR", total: "40", count: 1 }],
        convertedTotal: null,
        convertedCurrency: null,
        missingCurrencies: ["EUR"],
      },
    ]);
  });
});

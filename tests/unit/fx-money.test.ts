import { describe, expect, it } from "vitest";
import type { PaidTotalDTO, PlannedTotalDTO, TripExchangeRateDTO } from "@/shared/dto";
import { convertExactDecimal, convertedBudgetComparisonOf, currencyMinorDigits, isPositiveRate } from "@/shared/money";
import { exchangeRatesPutSchema, exchangeRatesRefreshSchema } from "@/shared/schemas";

function rateRow(fromCurrency: string, toCurrency: string, rate: string): TripExchangeRateDTO {
  return {
    fromCurrency,
    toCurrency,
    rate,
    source: "manual",
    fetchedAt: null,
    updatedAt: "2026-12-01T00:00:00.000Z",
  };
}

describe("FX rate validation and minor digits", () => {
  it("validates positive rates up to 10 integer and 10 decimal digits", () => {
    expect(isPositiveRate("1")).toBe(true);
    expect(isPositiveRate("0.0066666667")).toBe(true);
    expect(isPositiveRate("0.0000000001")).toBe(true);
    expect(isPositiveRate("9999999999.9999999999")).toBe(true);

    expect(isPositiveRate("0")).toBe(false);
    expect(isPositiveRate("0.0000000000")).toBe(false);
    expect(isPositiveRate("01.5")).toBe(false);
    expect(isPositiveRate("-1")).toBe(false);
    expect(isPositiveRate("1.12345678901")).toBe(false);
    expect(isPositiveRate("10000000000")).toBe(false);
    expect(isPositiveRate(1.5)).toBe(false);
  });

  it("returns standard minor digits clamped to 0..4", () => {
    expect(currencyMinorDigits("JPY")).toBe(0);
    expect(currencyMinorDigits("KRW")).toBe(0);
    expect(currencyMinorDigits("USD")).toBe(2);
    expect(currencyMinorDigits("EUR")).toBe(2);
    expect(currencyMinorDigits("KWD")).toBe(3);
    expect(currencyMinorDigits("BHD")).toBe(3);
  });

  it("validates exchangeRatesPutSchema and exchangeRatesRefreshSchema", () => {
    expect(
      exchangeRatesPutSchema.parse({
        rates: [{ fromCurrency: "JPY", toCurrency: "USD", rate: " 0.00666667 " }],
      }),
    ).toEqual({
      rates: [{ fromCurrency: "JPY", toCurrency: "USD", rate: "0.00666667" }],
    });

    // Rejects same currency, duplicate pairs, zero/negative rates, invalid currency codes
    expect(
      exchangeRatesPutSchema.safeParse({
        rates: [{ fromCurrency: "USD", toCurrency: "USD", rate: "1" }],
      }).success,
    ).toBe(false);
    expect(
      exchangeRatesPutSchema.safeParse({
        rates: [
          { fromCurrency: "JPY", toCurrency: "USD", rate: "0.0067" },
          { fromCurrency: "JPY", toCurrency: "USD", rate: "0.0068" },
        ],
      }).success,
    ).toBe(false);
    expect(
      exchangeRatesPutSchema.safeParse({
        rates: [{ fromCurrency: "JPY", toCurrency: "USD", rate: "0" }],
      }).success,
    ).toBe(false);
    expect(exchangeRatesPutSchema.safeParse({ rates: [] }).success).toBe(false);

    expect(exchangeRatesRefreshSchema.parse({})).toEqual({});
    expect(exchangeRatesRefreshSchema.parse({ currencies: ["JPY", "EUR"], overwriteManual: false })).toEqual({
      currencies: ["JPY", "EUR"],
      overwriteManual: false,
    });
    expect(exchangeRatesRefreshSchema.safeParse({ currencies: ["INVALID"] }).success).toBe(false);
  });
});

describe("convertExactDecimal (BigInt half-up arithmetic)", () => {
  it("converts across JPY (0 decimals), USD/EUR (2 decimals), and KWD (3 decimals)", () => {
    // 10000 JPY * 0.00666667 USD/JPY = 66.6667 -> rounds half-up to 66.67 USD
    expect(convertExactDecimal("10000", "0.00666667", currencyMinorDigits("USD"))).toBe("66.67");
    // 100.25 USD * 150 JPY/USD = 15037.5 -> rounds half-up to 15038 JPY
    expect(convertExactDecimal("100.25", "150", currencyMinorDigits("JPY"))).toBe("15038");
    // 10.5 USD * 0.305 KWD/USD = 3.2025 -> rounds half-up to 3.203 KWD
    expect(convertExactDecimal("10.5", "0.305", currencyMinorDigits("KWD"))).toBe("3.203");
    // Exact integer / shorter scale than targetFractionDigits
    expect(convertExactDecimal("10", "1.5", 2)).toBe("15");
    expect(convertExactDecimal("0", "1.08695652", 2)).toBe("0");
  });

  it("enforces exact half-up rounding boundaries", () => {
    expect(convertExactDecimal("1", "0.005", 2)).toBe("0.01");
    expect(convertExactDecimal("1", "0.0049", 2)).toBe("0");
    expect(convertExactDecimal("1", "0.5", 0)).toBe("1");
    expect(convertExactDecimal("1", "0.49999999", 0)).toBe("0");
    expect(convertExactDecimal("1", "0.0005", 3)).toBe("0.001");
    expect(convertExactDecimal("1", "0.00049", 3)).toBe("0");
  });

  it("handles huge BigInt values with zero IEEE-754 float drift", () => {
    // 99999999999999.9999 * 1.00000001 = 100000000999999.999899999999 -> rounds half-up to 100000000999999.9999
    expect(convertExactDecimal("99999999999999.9999", "1.00000001", 4)).toBe("100000000999999.9999");
    // 9007199254740993 (exceeds Number.MAX_SAFE_INTEGER) * 1.01 = 9097271247288402.93
    expect(convertExactDecimal("9007199254740993", "1.01", 2)).toBe("9097271247288402.93");
  });
});

describe("convertedBudgetComparisonOf", () => {
  const plannedBase: PlannedTotalDTO[] = [
    { currency: "EUR", total: "500", priceCount: 1, unverifiedCount: 1, byType: [{ type: "lodging", amount: "500" }] },
    {
      currency: "JPY",
      total: "150000",
      priceCount: 2,
      unverifiedCount: 1,
      byType: [{ type: "meal", amount: "150000" }],
    },
    {
      currency: "USD",
      total: "1200.5",
      priceCount: 1,
      unverifiedCount: 2,
      byType: [{ type: "flight", amount: "1200.5" }],
    },
  ];
  const paidBase: PaidTotalDTO[] = [
    { currency: "JPY", total: "30000", paidCount: 1 },
    { currency: "USD", total: "1200.5", paidCount: 1 },
  ];

  it("returns null when budget is null or neither foreign items nor foreign rates for the budget currency exist", () => {
    expect(convertedBudgetComparisonOf(null, plannedBase, paidBase, [rateRow("JPY", "USD", "0.0067")])).toBeNull();
    expect(
      convertedBudgetComparisonOf(
        { amount: "3500", currency: "USD" },
        [{ currency: "USD", total: "1200", priceCount: 1, unverifiedCount: 0, byType: [] }],
        [{ currency: "USD", total: "600", paidCount: 1 }],
        [rateRow("GBP", "EUR", "1.17")],
      ),
    ).toBeNull();
    expect(convertedBudgetComparisonOf({ amount: "3500", currency: "USD" }, [], [], [])).toBeNull();
  });

  it("activates when only saved rates targeting budget.currency exist even if all items use budget.currency", () => {
    const cmp = convertedBudgetComparisonOf(
      { amount: "3500", currency: "USD" },
      [
        {
          currency: "USD",
          total: "600",
          priceCount: 1,
          unverifiedCount: 0,
          byType: [{ type: "lodging", amount: "600" }],
        },
      ],
      [],
      [rateRow("JPY", "USD", "0.0066666667")],
    );
    expect(cmp).toEqual({
      currency: "USD",
      budget: "3500",
      convertedPlanned: "600",
      convertedPaid: "0",
      remaining: "2900",
      over: false,
      unverifiedCount: 0,
      convertedCurrencies: [],
      missingCurrencies: [],
    });
  });

  it("computes complete multi-currency conversion and over/under state", () => {
    const rates = [
      rateRow("JPY", "USD", "0.00666667"), // 150000 -> 1000.00, 30000 -> 200.00
      rateRow("EUR", "USD", "1.08695652"), // 500 -> 543.48
      rateRow("GBP", "EUR", "1.17"), // different target currency, ignored
    ];
    // Total planned = 1200.5 + 1000 + 543.48 = 2743.98; remaining under 3500 = 756.02
    const under = convertedBudgetComparisonOf({ amount: "3500", currency: "USD" }, plannedBase, paidBase, rates);
    expect(under).toEqual({
      currency: "USD",
      budget: "3500",
      convertedPlanned: "2743.98",
      convertedPaid: "1400.5",
      remaining: "756.02",
      over: false,
      unverifiedCount: 4,
      convertedCurrencies: ["EUR", "JPY"],
      missingCurrencies: [],
    });

    // Over budget when budget is 2500 -> 2743.98 - 2500 = 243.98 over
    const over = convertedBudgetComparisonOf({ amount: "2500", currency: "USD" }, plannedBase, paidBase, rates);
    expect(over).toEqual({
      currency: "USD",
      budget: "2500",
      convertedPlanned: "2743.98",
      convertedPaid: "1400.5",
      remaining: "243.98",
      over: true,
      unverifiedCount: 4,
      convertedCurrencies: ["EUR", "JPY"],
      missingCurrencies: [],
    });
  });

  it("reports missingCurrencies cleanly and includes paid-only foreign currencies", () => {
    const rates = [rateRow("JPY", "USD", "0.00666667")];
    const paidWithThb: PaidTotalDTO[] = [...paidBase, { currency: "THB", total: "3500", paidCount: 1 }];
    const cmp = convertedBudgetComparisonOf({ amount: "3500", currency: "USD" }, plannedBase, paidWithThb, rates);
    expect(cmp).toEqual({
      currency: "USD",
      budget: "3500",
      convertedPlanned: "2200.5", // 1200.5 USD + 1000 USD (from 150000 JPY); EUR omitted until rated
      convertedPaid: "1400.5", // 1200.5 USD + 200 USD (from 30000 JPY); THB omitted until rated
      remaining: "1299.5",
      over: false,
      unverifiedCount: 3, // USD (2) + JPY (1); unrated EUR (1) excluded from converted total
      convertedCurrencies: ["JPY"],
      missingCurrencies: ["EUR", "THB"],
    });
  });
});

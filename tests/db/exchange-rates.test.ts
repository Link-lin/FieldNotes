import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { sql, type Kysely } from "kysely";
import * as m0022 from "../../db/migrations/0022_trip_fx_rates";
import type { Actor } from "@/server/auth/actor";
import { resetRateLimits } from "@/server/core/rate-limit";
import { applyProposal } from "@/server/modules/ai/proposal.service";
import { createItem } from "@/server/modules/items/items.service";
import { clearFxCacheForTests } from "@/server/modules/trips/fx.service";
import { createTrip, getTripDetail, updateTrip } from "@/server/modules/trips/trips.service";
import type { ConvertedBudgetComparisonDTO, TripExchangeRateDTO } from "@/shared/dto";
import { event, grant, makeActor, NOW, reset, testDb, tripInput } from "./helpers";

const session = vi.hoisted(() => ({ actor: null as Actor | null }));
vi.mock("@/server/auth/session", async () => {
  const { HttpError } = await import("@/server/core/http/errors");
  return {
    currentActor: async () => session.actor,
    requireActor: async () => {
      if (!session.actor) throw new HttpError(401, "unauthenticated", "Sign in to continue.");
      return session.actor;
    },
  };
});

const putRatesRoute = await import("@/app/api/trips/[tripId]/exchange-rates/route");
const deleteRateRoute = await import("@/app/api/trips/[tripId]/exchange-rates/[fromCurrency]/route");
const refreshRatesRoute = await import("@/app/api/trips/[tripId]/exchange-rates/refresh/route");

const ORIGIN = "http://localhost:3000";

function jsonReq(method: string, path: string, body?: unknown, origin: string | null = ORIGIN): Request {
  return new Request(`${ORIGIN}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...(origin ? { origin } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

const ctx = <T extends object>(p: T) => ({ params: Promise.resolve(p) });

async function tableExists(name: string): Promise<boolean> {
  const row = await sql<{ exists: boolean }>`
    select exists (
      select 1 from information_schema.tables where table_schema = 'public' and table_name = ${name}
    ) as exists
  `.execute(testDb());
  return row.rows[0]?.exists === true;
}

let server: Server;
let mockFxUrl = "";
const seenRequests: Array<{ url: string }> = [];
let mockRatesResponse: { status: number; body: unknown } = {
  status: 200,
  body: { base: "USD", rates: { JPY: 150, EUR: 0.92 } },
};

beforeAll(async () => {
  server = createServer((req: IncomingMessage, res: ServerResponse) => {
    seenRequests.push({ url: req.url ?? "" });
    res.writeHead(mockRatesResponse.status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(mockRatesResponse.body));
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address() as AddressInfo;
  mockFxUrl = `http://127.0.0.1:${addr.port}/v1/latest`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
});

describe("0022_trip_fx_rates migration & constraints", () => {
  beforeEach(async () => {
    await reset();
  });

  it("enforces positive rate, distinct currencies, source check, cascade delete, and clean down/up", async () => {
    expect(await tableExists("trip_exchange_rates")).toBe(true);
    const owner = await makeActor("owner@example.com", "Link");
    const trip = await createTrip(testDb(), owner, tripInput, NOW);

    // rate <= 0 violates check (rate > 0)
    await expect(
      testDb()
        .insertInto("trip_exchange_rates")
        .values({ trip_id: trip.id, from_currency: "JPY", to_currency: "USD", rate: "0", source: "manual" })
        .execute(),
    ).rejects.toMatchObject({ code: "23514" });

    // from_currency = to_currency violates trip_exchange_rates_distinct_currencies
    await expect(
      testDb()
        .insertInto("trip_exchange_rates")
        .values({ trip_id: trip.id, from_currency: "USD", to_currency: "USD", rate: "1", source: "manual" })
        .execute(),
    ).rejects.toMatchObject({ code: "23514" });

    // invalid source violates check
    await expect(
      testDb()
        .insertInto("trip_exchange_rates")
        .values({
          trip_id: trip.id,
          from_currency: "JPY",
          to_currency: "USD",
          rate: "0.00666667",
          source: "other" as "manual",
        })
        .execute(),
    ).rejects.toMatchObject({ code: "23514" });

    // Valid insert + ON DELETE CASCADE
    await testDb()
      .insertInto("trip_exchange_rates")
      .values({
        trip_id: trip.id,
        from_currency: "JPY",
        to_currency: "USD",
        rate: "0.00666667",
        source: "manual",
      })
      .execute();

    await testDb().deleteFrom("trips").where("id", "=", trip.id).execute();
    expect(await testDb().selectFrom("trip_exchange_rates").select("trip_id").execute()).toEqual([]);

    // down() and re-up()
    const rawDb = testDb() as unknown as Kysely<unknown>;
    await m0022.down(rawDb);
    try {
      expect(await tableExists("trip_exchange_rates")).toBe(false);
    } finally {
      await m0022.up(rawDb);
    }
    expect(await tableExists("trip_exchange_rates")).toBe(true);
  });
});

describe("trip exchange rates API, role matrix, privacy, and money invariants", () => {
  let owner: Actor, editor: Actor, viewer: Actor, stranger: Actor;

  beforeEach(async () => {
    await reset();
    clearFxCacheForTests();
    resetRateLimits();
    vi.unstubAllEnvs();
    vi.stubEnv("FX_RATES_URL", mockFxUrl);
    seenRequests.length = 0;
    mockRatesResponse = { status: 200, body: { base: "USD", rates: { JPY: 150, EUR: 0.92 } } };

    owner = await makeActor("owner@example.com", "Link");
    editor = await makeActor("editor@example.com", "Kai");
    viewer = await makeActor("viewer@example.com", "Sam");
    stranger = await makeActor("stranger@example.com", "Eve");
    session.actor = null;
  });

  afterEach(() => {
    clearFxCacheForTests();
    resetRateLimits();
    vi.unstubAllEnvs();
  });

  it("enforces auth, Origin checks, role matrix (owner 200, editor/viewer 403, stranger 404), and private no-store", async () => {
    const trip = await createTrip(testDb(), owner, tripInput, NOW);
    await grant(trip.id, editor, "accepted", "editor");
    await grant(trip.id, viewer, "accepted", "viewer");

    // Unauthenticated -> 401
    const unauthPut = await putRatesRoute.PUT(
      jsonReq("PUT", `/api/trips/${trip.id}/exchange-rates`, {
        rates: [{ fromCurrency: "JPY", toCurrency: "USD", rate: "0.0067" }],
      }),
      ctx({ tripId: trip.id }),
    );
    expect(unauthPut.status).toBe(401);
    expect(unauthPut.headers.get("cache-control")).toBe("private, no-store");

    // Missing or wrong Origin -> 403
    session.actor = owner;
    const noOrigin = await putRatesRoute.PUT(
      jsonReq(
        "PUT",
        `/api/trips/${trip.id}/exchange-rates`,
        { rates: [{ fromCurrency: "JPY", toCurrency: "USD", rate: "0.0067" }] },
        null,
      ),
      ctx({ tripId: trip.id }),
    );
    expect(noOrigin.status).toBe(403);
    expect(noOrigin.headers.get("cache-control")).toBe("private, no-store");

    const badOrigin = await refreshRatesRoute.POST(
      jsonReq("POST", `/api/trips/${trip.id}/exchange-rates/refresh`, {}, "https://evil.example"),
      ctx({ tripId: trip.id }),
    );
    expect(badOrigin.status).toBe(403);

    // Editor -> 403 on PUT, DELETE, POST refresh
    session.actor = editor;
    expect(
      (
        await putRatesRoute.PUT(
          jsonReq("PUT", `/api/trips/${trip.id}/exchange-rates`, {
            rates: [{ fromCurrency: "JPY", toCurrency: "USD", rate: "0.0067" }],
          }),
          ctx({ tripId: trip.id }),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await deleteRateRoute.DELETE(
          jsonReq("DELETE", `/api/trips/${trip.id}/exchange-rates/JPY`),
          ctx({ tripId: trip.id, fromCurrency: "JPY" }),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await refreshRatesRoute.POST(
          jsonReq("POST", `/api/trips/${trip.id}/exchange-rates/refresh`, {}),
          ctx({ tripId: trip.id }),
        )
      ).status,
    ).toBe(403);

    // Viewer -> 403 on PUT, DELETE, POST refresh
    session.actor = viewer;
    expect(
      (
        await putRatesRoute.PUT(
          jsonReq("PUT", `/api/trips/${trip.id}/exchange-rates`, {
            rates: [{ fromCurrency: "JPY", toCurrency: "USD", rate: "0.0067" }],
          }),
          ctx({ tripId: trip.id }),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await deleteRateRoute.DELETE(
          jsonReq("DELETE", `/api/trips/${trip.id}/exchange-rates/JPY`),
          ctx({ tripId: trip.id, fromCurrency: "JPY" }),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await refreshRatesRoute.POST(
          jsonReq("POST", `/api/trips/${trip.id}/exchange-rates/refresh`, {}),
          ctx({ tripId: trip.id }),
        )
      ).status,
    ).toBe(403);

    // Stranger -> 404 on PUT, DELETE, POST refresh
    session.actor = stranger;
    expect(
      (
        await putRatesRoute.PUT(
          jsonReq("PUT", `/api/trips/${trip.id}/exchange-rates`, {
            rates: [{ fromCurrency: "JPY", toCurrency: "USD", rate: "0.0067" }],
          }),
          ctx({ tripId: trip.id }),
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await deleteRateRoute.DELETE(
          jsonReq("DELETE", `/api/trips/${trip.id}/exchange-rates/JPY`),
          ctx({ tripId: trip.id, fromCurrency: "JPY" }),
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await refreshRatesRoute.POST(
          jsonReq("POST", `/api/trips/${trip.id}/exchange-rates/refresh`, {}),
          ctx({ tripId: trip.id }),
        )
      ).status,
    ).toBe(404);
  });

  it("persists manual and reference rates, bumps trip version, keeps plan_items prices untouched, and exposes TripDetailDTO to all roles", async () => {
    const trip = await createTrip(testDb(), owner, tripInput, NOW);
    await grant(trip.id, editor, "accepted", "editor");
    await grant(trip.id, viewer, "accepted", "viewer");

    const jpyItem = await createItem(
      testDb(),
      owner,
      trip.id,
      event({
        title: "Kyoto Ryokan",
        plannedPrice: { amount: "45000", currency: "JPY", label: "quote" },
        paidPrice: { amount: "15000", currency: "JPY", paidDate: "2026-10-01" },
      }),
      NOW,
    );
    const eurItem = await createItem(
      testDb(),
      owner,
      trip.id,
      event({
        title: "Rail Pass Voucher",
        localDate: "2026-11-18",
        plannedPrice: { amount: "200", currency: "EUR", label: "estimate" },
      }),
      NOW,
    );
    const usdItem = await createItem(
      testDb(),
      owner,
      trip.id,
      event({
        title: "Flight",
        localDate: "2026-11-15",
        plannedPrice: { amount: "1100", currency: "USD", label: "quote" },
        paidPrice: { amount: "1100", currency: "USD", paidDate: "2026-10-01" },
      }),
      NOW,
    );

    const beforeDetail = await getTripDetail(testDb(), owner, trip.id, NOW);
    const v0 = beforeDetail.trip.version;
    expect(beforeDetail.exchangeRates).toEqual([]);
    expect(beforeDetail.convertedBudgetComparison).toEqual({
      currency: "USD",
      budget: "3500",
      convertedPlanned: "1100",
      convertedPaid: "1100",
      remaining: "2400",
      over: false,
      unverifiedCount: 0,
      convertedCurrencies: [],
      missingCurrencies: ["EUR", "JPY"],
    });

    // Rejects rate targeting wrong currency when budget_currency is USD
    session.actor = owner;
    const mismatchRes = await putRatesRoute.PUT(
      jsonReq("PUT", `/api/trips/${trip.id}/exchange-rates`, {
        rates: [{ fromCurrency: "JPY", toCurrency: "EUR", rate: "0.0061" }],
      }),
      ctx({ tripId: trip.id }),
    );
    expect(mismatchRes.status).toBe(422);

    // Owner saves manual JPY -> USD rate
    const putRes = await putRatesRoute.PUT(
      jsonReq("PUT", `/api/trips/${trip.id}/exchange-rates`, {
        rates: [{ fromCurrency: "JPY", toCurrency: "USD", rate: "0.007" }],
      }),
      ctx({ tripId: trip.id }),
    );
    expect(putRes.status).toBe(200);
    expect(putRes.headers.get("cache-control")).toBe("private, no-store");
    const putBody = (await putRes.json()) as {
      exchangeRates: TripExchangeRateDTO[];
      convertedBudgetComparison: ConvertedBudgetComparisonDTO;
    };
    expect(putBody.exchangeRates).toHaveLength(1);
    expect(putBody.exchangeRates[0]).toMatchObject({
      fromCurrency: "JPY",
      toCurrency: "USD",
      rate: "0.007",
      source: "manual",
      fetchedAt: null,
    });
    // 1100 USD + (45000 * 0.007 = 315 USD) = 1415 USD; EUR still missing
    expect(putBody.convertedBudgetComparison).toMatchObject({
      convertedPlanned: "1415",
      convertedPaid: "1205", // 1100 + 15000 * 0.007 = 1205
      convertedCurrencies: ["JPY"],
      missingCurrencies: ["EUR"],
    });

    const afterPutDetail = await getTripDetail(testDb(), owner, trip.id, NOW);
    expect(afterPutDetail.trip.version).toBe(v0 + 1);

    // Refresh with overwriteManual: false preserves manual JPY rate and fetches EUR only!
    const refreshPreserveRes = await refreshRatesRoute.POST(
      jsonReq("POST", `/api/trips/${trip.id}/exchange-rates/refresh`, { overwriteManual: false }),
      ctx({ tripId: trip.id }),
    );
    expect(refreshPreserveRes.status).toBe(200);
    expect(refreshPreserveRes.headers.get("cache-control")).toBe("private, no-store");
    const refreshPreserveBody = (await refreshPreserveRes.json()) as {
      exchangeRates: TripExchangeRateDTO[];
      convertedBudgetComparison: ConvertedBudgetComparisonDTO;
      updatedCurrencies: string[];
      unavailableCurrencies: string[];
    };
    expect(refreshPreserveBody.updatedCurrencies).toEqual(["EUR"]);
    expect(refreshPreserveBody.unavailableCurrencies).toEqual([]);
    expect(seenRequests).toHaveLength(1);
    // Privacy check: upstream saw ONLY currency codes, zero trip/user IDs or titles!
    expect(seenRequests[0]!.url).toBe("/v1/latest?base=USD&symbols=EUR");
    expect(seenRequests[0]!.url).not.toContain(trip.id);
    expect(seenRequests[0]!.url).not.toContain(owner.userId);
    expect(refreshPreserveBody.exchangeRates.find((r) => r.fromCurrency === "JPY")?.rate).toBe("0.007");
    expect(refreshPreserveBody.exchangeRates.find((r) => r.fromCurrency === "JPY")?.source).toBe("manual");
    expect(refreshPreserveBody.exchangeRates.find((r) => r.fromCurrency === "EUR")).toMatchObject({
      rate: "1.0869565217",
      source: "reference",
    });

    // Default refresh (no body -> overwriteManual defaults true) updates JPY to reference 0.0066666667
    const refreshAllRes = await refreshRatesRoute.POST(
      jsonReq("POST", `/api/trips/${trip.id}/exchange-rates/refresh`),
      ctx({ tripId: trip.id }),
    );
    expect(refreshAllRes.status).toBe(200);
    const refreshAllBody = (await refreshAllRes.json()) as {
      exchangeRates: TripExchangeRateDTO[];
      convertedBudgetComparison: ConvertedBudgetComparisonDTO;
      updatedCurrencies: string[];
    };
    expect(refreshAllBody.updatedCurrencies).toEqual(["EUR", "JPY"]);
    expect(refreshAllBody.exchangeRates.find((r) => r.fromCurrency === "JPY")).toMatchObject({
      rate: "0.0066666667",
      source: "reference",
    });

    // Readable identically by owner, editor, and viewer
    for (const actor of [owner, editor, viewer]) {
      const d = await getTripDetail(testDb(), actor, trip.id, NOW);
      expect(d.exchangeRates).toHaveLength(2);
      expect(d.convertedBudgetComparison?.convertedCurrencies).toEqual(["EUR", "JPY"]);
      expect(d.convertedBudgetComparison?.missingCurrencies).toEqual([]);
      // Stored plan_items prices remain 100% untouched in original currencies
      expect(d.items.find((i) => i.id === jpyItem.id)?.plannedPrice).toEqual({
        amount: "45000",
        currency: "JPY",
        label: "quote",
        source: "owner",
      });
      expect(d.items.find((i) => i.id === jpyItem.id)?.paidPrice).toEqual({
        amount: "15000",
        currency: "JPY",
        paidDate: "2026-10-01",
      });
      expect(d.items.find((i) => i.id === eurItem.id)?.plannedPrice?.currency).toBe("EUR");
      expect(d.items.find((i) => i.id === usdItem.id)?.plannedPrice?.amount).toBe("1100");
    }

    // Owner deletes JPY rate -> version bumps and JPY returns to missingCurrencies
    const vBeforeDelete = (await getTripDetail(testDb(), owner, trip.id, NOW)).trip.version;
    const delRes = await deleteRateRoute.DELETE(
      jsonReq("DELETE", `/api/trips/${trip.id}/exchange-rates/JPY`),
      ctx({ tripId: trip.id, fromCurrency: "JPY" }),
    );
    expect(delRes.status).toBe(200);
    expect(delRes.headers.get("cache-control")).toBe("private, no-store");
    const delBody = (await delRes.json()) as {
      exchangeRates: TripExchangeRateDTO[];
      convertedBudgetComparison: ConvertedBudgetComparisonDTO;
    };
    expect(delBody.exchangeRates.map((r) => r.fromCurrency)).toEqual(["EUR"]);
    expect(delBody.convertedBudgetComparison.missingCurrencies).toEqual(["JPY"]);
    expect((await getTripDetail(testDb(), owner, trip.id, NOW)).trip.version).toBe(vBeforeDelete + 1);

    // Invalid fromCurrency on DELETE -> 422
    const badDel = await deleteRateRoute.DELETE(
      jsonReq("DELETE", `/api/trips/${trip.id}/exchange-rates/XXX`),
      ctx({ tripId: trip.id, fromCurrency: "XXX" }),
    );
    expect(badDel.status).toBe(422);
  });

  it("returns 422 on PUT and refresh without a budget and enforces 20/min rate limit", async () => {
    const noBudgetTrip = await createTrip(testDb(), owner, { ...tripInput, budget: null }, NOW);
    session.actor = owner;

    const noBudgetPutRes = await putRatesRoute.PUT(
      jsonReq("PUT", `/api/trips/${noBudgetTrip.id}/exchange-rates`, {
        rates: [{ fromCurrency: "JPY", toCurrency: "USD", rate: "0.0067" }],
      }),
      ctx({ tripId: noBudgetTrip.id }),
    );
    expect(noBudgetPutRes.status).toBe(422);

    const noBudgetRes = await refreshRatesRoute.POST(
      jsonReq("POST", `/api/trips/${noBudgetTrip.id}/exchange-rates/refresh`, {}),
      ctx({ tripId: noBudgetTrip.id }),
    );
    expect(noBudgetRes.status).toBe(422);

    resetRateLimits();
    const budgetedTrip = await createTrip(testDb(), owner, tripInput, NOW);
    await updateTrip(
      testDb(),
      owner,
      budgetedTrip.id,
      { ...tripInput, expectedVersion: 1, budget: { amount: "3500", currency: "USD" } },
      NOW,
    );
    for (let i = 0; i < 20; i++) {
      const r = await refreshRatesRoute.POST(
        jsonReq("POST", `/api/trips/${budgetedTrip.id}/exchange-rates/refresh`, { currencies: ["JPY"] }),
        ctx({ tripId: budgetedTrip.id }),
      );
      expect(r.status).toBe(200);
    }
    const limited = await refreshRatesRoute.POST(
      jsonReq("POST", `/api/trips/${budgetedTrip.id}/exchange-rates/refresh`, { currencies: ["JPY"] }),
      ctx({ tripId: budgetedTrip.id }),
    );
    expect(limited.status).toBe(429);
    expect(limited.headers.get("cache-control")).toBe("private, no-store");
  });

  it("prunes stale trip_exchange_rates on budget currency change or clear (updateTrip and AI set_trip_details)", async () => {
    const trip = await createTrip(testDb(), owner, { ...tripInput, budget: { amount: "3500", currency: "USD" } }, NOW);
    session.actor = owner;

    await putRatesRoute.PUT(
      jsonReq("PUT", `/api/trips/${trip.id}/exchange-rates`, {
        rates: [
          { fromCurrency: "EUR", toCurrency: "USD", rate: "1.085" },
          { fromCurrency: "JPY", toCurrency: "USD", rate: "0.0067" },
        ],
      }),
      ctx({ tripId: trip.id }),
    );
    expect((await getTripDetail(testDb(), owner, trip.id, NOW)).exchangeRates).toHaveLength(2);

    // Changing budget USD -> EUR via updateTrip prunes all USD-targeted / EUR-sourced rates
    await updateTrip(
      testDb(),
      owner,
      trip.id,
      { ...tripInput, expectedVersion: 2, budget: { amount: "3200", currency: "EUR" } },
      NOW,
    );
    const afterChange = await getTripDetail(testDb(), owner, trip.id, NOW);
    expect(afterChange.trip.budget).toEqual({ amount: "3200", currency: "EUR" });
    expect(afterChange.exchangeRates).toEqual([]);

    // Re-add USD -> EUR and GBP -> EUR, then change to GBP via AI set_trip_details:
    // GBP -> GBP wouldn't exist, USD -> EUR gets pruned; seed USD -> GBP to confirm matching target stays
    await putRatesRoute.PUT(
      jsonReq("PUT", `/api/trips/${trip.id}/exchange-rates`, {
        rates: [{ fromCurrency: "USD", toCurrency: "EUR", rate: "0.92" }],
      }),
      ctx({ tripId: trip.id }),
    );
    await testDb()
      .insertInto("trip_exchange_rates")
      .values({ trip_id: trip.id, from_currency: "EUR", to_currency: "GBP", rate: "0.85", source: "manual" })
      .execute();

    const proposalId = randomUUID();
    await testDb()
      .insertInto("trip_proposals")
      .values({
        id: proposalId,
        trip_id: trip.id,
        created_by_user_id: owner.userId,
        message_id: null,
        status: "pending",
        summary: "Switch trip budget to GBP",
        ops_json: JSON.stringify([
          {
            opId: "op-gbp-budget",
            kind: "set_trip_details",
            status: "pending",
            budget: { amount: "2800", currency: "GBP" },
          },
        ]),
      })
      .execute();

    await applyProposal(testDb(), owner, trip.id, proposalId, { opId: "op-gbp-budget" }, NOW);
    const afterAiChange = await getTripDetail(testDb(), owner, trip.id, NOW);
    expect(afterAiChange.trip.budget).toEqual({ amount: "2800", currency: "GBP" });
    expect(afterAiChange.exchangeRates.map((r) => `${r.fromCurrency}->${r.toCurrency}`)).toEqual(["EUR->GBP"]);

    // Clearing budget (GBP -> null) via updateTrip deletes all remaining rates
    await updateTrip(
      testDb(),
      owner,
      trip.id,
      { ...tripInput, expectedVersion: afterAiChange.trip.version, budget: null },
      NOW,
    );
    expect((await getTripDetail(testDb(), owner, trip.id, NOW)).exchangeRates).toEqual([]);
  });
});

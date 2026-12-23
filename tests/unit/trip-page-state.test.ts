import { describe, expect, it } from "vitest";
import type { TripProposalDTO } from "@/shared/ai-chat";
import type { PlanItemDTO, TripDetailDTO, TripExchangeRateDTO, TripExpenseDTO } from "@/shared/dto";
import {
  applyProposalItemsToOptimistic,
  EMPTY_OPTIMISTIC,
  filterSettledProposals,
  mergeNavSearch,
  mergeOptimisticItems,
  mergeTripSummary,
  opSettlementKey,
  pruneResolvedOptimistic,
  reconcileAddedItem,
  reconcileClearOverdue,
  reconcilePendingTemps,
  rollbackOptimisticClearOverdue,
  rollbackReviewUpserts,
  startOptimisticClearOverdue,
  withLiveTripData,
  type OptimisticState,
} from "@/features/trips/TripPage/trip-page-state";

function makeItem(id: string, version: number, overrides: Partial<PlanItemDTO> = {}): PlanItemDTO {
  return {
    id,
    version,
    type: "activity",
    title: `Item ${id}`,
    source: "manual",
    reviewedAt: "2026-12-22T00:00:00.000Z",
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
    plannedPrice: null,
    paidPrice: null,
    confirmationRef: null,
    localDate: "2026-12-23",
    localTime: "10:00",
    timeZone: "Pacific/Honolulu",
    timeDisambiguation: null,
    durationMinutes: 60,
    timelineDate: "2026-12-23",
    sortInstant: "2026-12-23T20:00:00.000Z",
    flightDetails: null,
    createdAt: "2026-12-22T00:00:00.000Z",
    updatedAt: "2026-12-22T00:00:00.000Z",
    ...overrides,
  };
}

function makeProposal(id: string, opIds: string[]): TripProposalDTO {
  return {
    id,
    tripId: "trip-1",
    messageId: null,
    summary: "Suggested update",
    status: "pending",
    createdAt: "2026-12-22T00:00:00.000Z",
    resolvedAt: null,
    ops: opIds.map((opId) => ({
      opId,
      kind: "delete_item",
      itemId: `item-${opId}`,
      itemTitle: `Item ${opId}`,
      baseVersion: 1,
      status: "pending",
    })),
  };
}

describe("TripPage optimistic reconciliation and history preservation", () => {
  it("drops non-in-flight edited upserts when deleted remotely so deleted items are never resurrected", () => {
    const edited = makeItem("a", 3, { title: "Edited A" });
    const created = makeItem("b", 1, { title: "New B" });
    const state: OptimisticState = {
      deletes: {},
      upserts: {
        a: { item: edited, minVersion: 3, created: false, inFlight: false },
        b: { item: created, minVersion: 1, created: true, inFlight: false },
      },
    };
    // Server refresh omits "a" (deleted elsewhere!) and has not returned "b" yet.
    const next = pruneResolvedOptimistic(state, [makeItem("other", 1)]);
    expect(next.upserts.a).toBeUndefined();
    expect(next.upserts.b).toBeDefined();

    const merged = mergeOptimisticItems([makeItem("other", 1)], next);
    expect(merged.map((m) => m.id).sort()).toEqual(["b", "other"]);
  });

  it("preserves prior unresolved edits if a subsequent review request fails", () => {
    const earlierEdit = makeItem("a", 4, { title: "Local edit", reviewedAt: null, source: "ai" });
    const reviewed = { ...earlierEdit, reviewedAt: "1970-01-01T00:00:00.000Z", version: 5 };
    const state: OptimisticState = {
      deletes: {},
      upserts: {
        a: {
          item: reviewed,
          minVersion: 5,
          created: false,
          inFlight: true,
          rollbackTo: { item: earlierEdit, minVersion: 4, created: false, inFlight: false },
        },
      },
    };
    const rolledBack = rollbackReviewUpserts(state, [earlierEdit]);
    expect(rolledBack.upserts.a?.item.title).toBe("Local edit");
    expect(rolledBack.upserts.a?.item.reviewedAt).toBeNull();
    expect(EMPTY_OPTIMISTIC.deletes).toEqual({});
  });

  it("blocks stale refresh or chat responses from resurrecting dismissed proposals or ops", () => {
    const stale = [makeProposal("p1", ["op1"]), makeProposal("p2", ["op2a", "op2b"])];
    const filtered = filterSettledProposals(stale, {
      proposalIds: new Set(["p1"]),
      opKeys: new Set([opSettlementKey("p2", "op2a")]),
    });
    expect(filtered).toHaveLength(1);
    expect(filtered[0]!.id).toBe("p2");
    expect(filtered[0]!.ops.find((o) => o.opId === "op2a")?.status).toBe("dismissed");
    expect(filtered[0]!.ops.find((o) => o.opId === "op2b")?.status).toBe("pending");
  });

  it("preserves day, view, and chat query params onto base URL when closing a side panel", () => {
    const next = mergeNavSearch("https://notes.example/trips/t1", {
      day: "2026-12-23",
      view: "bookings",
      chatOpen: true,
    });
    expect(next).toBe("/trips/t1?day=2026-12-23&view=bookings&chat=1");

    const clean = mergeNavSearch("https://notes.example/trips/t1?day=2026-12-23&chat=1", {
      day: "2026-12-23",
      view: "itinerary",
      chatOpen: true,
    });
    expect(clean).toBeNull();
  });

  it("recomputes convertedBudgetComparison when optimistic items or exchangeRates change", () => {
    const eurItem = makeItem("eur-1", 1, {
      plannedPrice: { amount: "100", currency: "EUR", label: "quote", source: "owner" },
      paidPrice: { amount: "50", currency: "EUR", paidDate: "2026-12-01" },
    });
    const baseData = {
      trip: {
        id: "trip-1",
        title: "Hawaii",
        destination: "Honolulu",
        startDate: "2026-12-20",
        endDate: "2026-12-27",
        timeZone: "Pacific/Honolulu",
        status: "upcoming",
        daysToStart: 10,
        dayIndex: null,
        daysSinceEnd: null,
        dayCount: 8,
        role: "owner",
        primaryOwner: true,
        ownerName: null,
        creatorGone: false,
        atlasLocation: null,
        cover: null,
        version: 1,
        budget: { amount: "500", currency: "USD" },
        today: "2026-12-10",
      },
      items: [eurItem],
      dayNotes: {},
      checklist: [],
      ideas: [],
      plannedTotals: [
        {
          currency: "EUR",
          total: "100",
          unverifiedCount: 0,
          priceCount: 1,
          byType: [{ type: "activity", amount: "100" }],
        },
      ],
      paidTotals: [{ currency: "EUR", total: "50", paidCount: 1 }],
      budgetComparison: { currency: "USD", budget: "500", planned: "0", remaining: "500", over: false },
      exchangeRates: [],
      convertedBudgetComparison: {
        currency: "USD",
        budget: "500",
        convertedPlanned: "0",
        convertedPaid: "0",
        remaining: "500",
        over: false,
        unverifiedCount: 0,
        convertedCurrencies: [],
        missingCurrencies: ["EUR"],
      },
      recentCurrencies: ["USD", "EUR"],
      pendingProposals: [],
      activeAiRun: null,
      members: [{ id: "user-1", name: "Owner", role: "owner" }],
      expenses: [],
      readAt: 0,
      openingHours: {},
      currentUserId: "user-1",
    } satisfies TripDetailDTO;

    // Unchanged references return exact same object
    expect(withLiveTripData(baseData, baseData.items, baseData.exchangeRates, baseData.expenses)).toBe(baseData);

    // Updating exchangeRates updates convertedBudgetComparison immediately
    const nextRates: TripExchangeRateDTO[] = [
      {
        fromCurrency: "EUR",
        toCurrency: "USD",
        rate: "1.1",
        source: "manual",
        fetchedAt: null,
        updatedAt: "2026-12-10T00:00:00Z",
      },
    ];
    const withRates = withLiveTripData(baseData, baseData.items, nextRates);
    expect(withRates.convertedBudgetComparison).toMatchObject({
      convertedPlanned: "110",
      convertedPaid: "55",
      remaining: "390",
      over: false,
      convertedCurrencies: ["EUR"],
      missingCurrencies: [],
    });

    // Adding an optimistic USD item updates both plannedTotals and convertedBudgetComparison
    const usdItem = makeItem("usd-1", 1, {
      plannedPrice: { amount: "400", currency: "USD", label: "quote", source: "owner" },
    });
    const withOptimistic = withLiveTripData(baseData, [eurItem, usdItem], nextRates);
    expect(withOptimistic.convertedBudgetComparison).toMatchObject({
      convertedPlanned: "510",
      remaining: "10",
      over: true,
    });

    // Adding an optimistic standalone expense updates paidTotals and convertedBudgetComparison at 0ms
    const expense: TripExpenseDTO = {
      id: "exp-1",
      title: "Airport train",
      category: "transport",
      amount: "25.50",
      currency: "USD",
      expenseDate: "2026-12-20",
      paidByUserId: "user-1",
      notes: null,
      createdAt: "2026-12-20T00:00:00Z",
      updatedAt: "2026-12-20T00:00:00Z",
    };
    const withExpense = withLiveTripData(baseData, [eurItem, usdItem], nextRates, [expense]);
    expect(withExpense.paidTotals).toEqual([
      { currency: "EUR", total: "50", paidCount: 1 },
      { currency: "USD", total: "25.5", paidCount: 1 },
    ]);
    expect(withExpense.convertedBudgetComparison?.convertedPaid).toBe("80.5");

    // Updating trip budget via mergeTripSummary updates both budgetComparison and convertedBudgetComparison at 0ms
    const updatedTrip = mergeTripSummary(
      baseData.trip,
      { ...baseData.trip, title: "Updated Hawaii" },
      { amount: "600", currency: "USD" },
    );
    expect(updatedTrip.version).toBe(baseData.trip.version + 1);
    const withUpdatedTrip = withLiveTripData(baseData, [eurItem, usdItem], nextRates, [expense], updatedTrip);
    expect(withUpdatedTrip.trip.title).toBe("Updated Hawaii");
    expect(withUpdatedTrip.convertedBudgetComparison).toMatchObject({
      budget: "600",
      convertedPlanned: "510",
      remaining: "90",
      over: false,
    });
  });

  it("applies proposal added/updated/deleted items into optimistic state and prunes cleanly on refresh", () => {
    const existing = makeItem("existing-1", 1, { title: "Old title" });
    const toDelete = makeItem("delete-1", 2, { title: "To delete" });
    const updated = makeItem("existing-1", 2, { title: "New title" });
    const created = makeItem("added-1", 1, { title: "Brand new stop", source: "ai" });

    const next = applyProposalItemsToOptimistic(
      EMPTY_OPTIMISTIC,
      [updated, created],
      [{ id: toDelete.id, version: toDelete.version }],
      new Set([existing.id, toDelete.id]),
    );

    expect(next.upserts["existing-1"]?.created).toBe(false);
    expect(next.upserts["added-1"]?.created).toBe(true);
    expect(next.deletes["delete-1"]?.version).toBe(2);

    const merged = mergeOptimisticItems([existing, toDelete], next);
    expect(merged.map((m) => [m.id, m.title])).toEqual([
      ["existing-1", "New title"],
      ["added-1", "Brand new stop"],
    ]);

    // Once server items arrive with updated/created items and deleted item removed, optimistic state prunes to empty.
    const pruned = pruneResolvedOptimistic(next, [updated, created]);
    expect(pruned).toEqual({ deletes: {}, upserts: {} });
  });

  it("reconciles partial and empty clear-overdue results without leaving un-cleared items at fake versions", () => {
    const overdueA = makeItem("a", 3, {
      bookingStatus: "needs_booking",
      bookingDueDate: "2026-12-10",
      bookingDueState: "overdue",
    });
    const overdueB = makeItem("b", 5, {
      bookingStatus: "needs_booking",
      bookingDueDate: "2026-12-11",
      bookingDueState: "overdue",
    });
    const priorB = { ...overdueB, title: "Local edit B" };
    const base: OptimisticState = {
      upserts: { b: { item: priorB, minVersion: 5, created: false, inFlight: false } },
      deletes: {},
    };

    const started = startOptimisticClearOverdue(base, [overdueA, priorB]);
    expect(started.upserts.a).toMatchObject({ minVersion: 4, inFlight: true });
    expect(started.upserts.a?.item.bookingDueDate).toBeNull();
    expect(started.upserts.b).toMatchObject({ minVersion: 6, inFlight: true });
    expect(started.upserts.b?.rollbackTo?.item.title).toBe("Local edit B");

    // Failed request rolls back cleanly, preserving prior unresolved local edit for b and removing a
    const failed = rollbackOptimisticClearOverdue(started, [overdueA, priorB]);
    expect(failed.upserts.a).toBeUndefined();
    expect(failed.upserts.b?.item.title).toBe("Local edit B");
    expect(failed.upserts.b?.inFlight).toBe(false);

    // Partial clear: only 'a' came back in cleared; 'b' must roll back to its prior entry instead of staying at v+1
    const partial = reconcileClearOverdue(started, [overdueA, priorB], [{ itemId: "a", version: 4 }]);
    expect(partial.upserts.a).toMatchObject({
      minVersion: 4,
      inFlight: false,
      item: { version: 4, bookingDueDate: null, bookingDueState: null },
    });
    expect(partial.upserts.b?.item).toEqual(priorB);
    expect(partial.upserts.b?.minVersion).toBe(5);

    // Empty clear: both items roll back cleanly
    const empty = reconcileClearOverdue(started, [overdueA, priorB], []);
    expect(empty.upserts.a).toBeUndefined();
    expect(empty.upserts.b?.item).toEqual(priorB);
  });

  it("preserves pending temp entries on server prop sync and reconciles added items race-free", () => {
    const server = [{ id: "srv-1", label: "Passport" }];
    const temp = { id: "opt-prep-123", label: "Plug adapter" };

    expect(reconcilePendingTemps(server, [...server, temp], "opt-prep-")).toEqual([...server, temp]);
    expect(reconcilePendingTemps(server, server, "opt-prep-")).toEqual(server);

    const created = { id: "srv-2", label: "Plug adapter" };
    // Normal replacement when temp is still in state
    expect(reconcileAddedItem([...server, temp], temp.id, created)).toEqual([...server, created]);
    // Concurrent router.refresh already delivered created.id without temp
    expect(reconcileAddedItem([...server, created], temp.id, created)).toEqual([...server, created]);
    // Concurrent prop overwrite dropped temp before API response settled
    expect(reconcileAddedItem(server, temp.id, created)).toEqual([...server, created]);
  });
});

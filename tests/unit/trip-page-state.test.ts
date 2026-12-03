import { describe, expect, it } from "vitest";
import type { TripProposalDTO } from "@/shared/ai-chat";
import type { PlanItemDTO } from "@/shared/dto";
import {
  EMPTY_OPTIMISTIC,
  filterSettledProposals,
  mergeNavSearch,
  mergeOptimisticItems,
  opSettlementKey,
  pruneResolvedOptimistic,
  rollbackReviewUpserts,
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
});

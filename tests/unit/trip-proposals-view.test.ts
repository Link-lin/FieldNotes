import { describe, expect, it } from "vitest";
import {
  buildProposalView,
  proposedItemDate,
  proposedItemTime,
  splitProposedAdditions,
} from "@/features/trips/TripPage/proposal-view";
import { parseMessageBlocks, tokenizeMessageInline } from "@/features/trips/AiChatPanel/MessageBody/message-blocks";
import { parseUserContext } from "@/features/trips/AiChatPanel/user-context";
import type { AddItemOp, AiProposedItem, ApplyProposalOverride, ProposalOp, TripProposalDTO } from "@/shared/ai-chat";

const TRIP_ID = "11111111-1111-4111-8111-111111111111";
const ITEM_A = "22222222-2222-4222-8222-222222222221";
const ITEM_B = "22222222-2222-4222-8222-222222222222";
const PROP_1 = "33333333-3333-4333-8333-333333333331";
const PROP_2 = "33333333-3333-4333-8333-333333333332";

type NonFlightProposedItem = Exclude<AiProposedItem, { type: "flight" }>;

function activity(over: Partial<NonFlightProposedItem> = {}): AiProposedItem {
  return {
    type: "activity",
    title: "Fushimi Inari Shrine",
    bookingStatus: "not_required",
    localDate: "2026-10-20",
    localTime: "09:00",
    timeZone: null,
    durationMinutes: 120,
    location: "Kyoto",
    notes: null,
    links: [],
    plannedPrice: null,
    ...over,
  };
}

function flight(over: Partial<Extract<AiProposedItem, { type: "flight" }>> = {}): AiProposedItem {
  return {
    type: "flight",
    title: "SFO to KIX",
    bookingStatus: "needs_booking",
    plannedDepartureDate: null,
    airline: "JAL",
    flightNumber: "JL1",
    departure: { airportCode: "SFO", localDateTime: "2026-10-19T13:30", timeZone: "America/Los_Angeles" },
    arrival: { airportCode: "KIX", localDateTime: "2026-10-20T17:15", timeZone: "Asia/Tokyo" },
    location: null,
    notes: null,
    links: [],
    plannedPrice: { amount: "980", currency: "USD" },
    ...over,
  };
}

function proposal(id: string, ops: ProposalOp[], over: Partial<TripProposalDTO> = {}): TripProposalDTO {
  return {
    id,
    tripId: TRIP_ID,
    messageId: null,
    status: "pending",
    summary: `Summary for ${id.slice(-1)}`,
    ops,
    createdAt: "2026-10-01T10:00:00.000Z",
    resolvedAt: null,
    ...over,
  };
}

describe("proposal-view helpers (CHAT-4)", () => {
  it("extracts proposed item date and time for activities and flights", () => {
    expect(proposedItemDate(activity({ localDate: "2026-10-21" }))).toBe("2026-10-21");
    expect(proposedItemTime(activity({ localTime: "14:30" }))).toBe("14:30");
    expect(proposedItemDate(activity({ localDate: null, localTime: null }))).toBeNull();
    expect(proposedItemTime(activity({ localDate: "2026-10-21", localTime: null }))).toBeNull();

    expect(proposedItemDate(flight())).toBe("2026-10-19");
    expect(proposedItemTime(flight())).toBe("13:30");

    const plannedOnly = flight({
      plannedDepartureDate: "2026-10-22",
      departure: { airportCode: "KIX", localDateTime: null, timeZone: null },
      arrival: { airportCode: "SFO", localDateTime: null, timeZone: null },
    });
    expect(proposedItemDate(plannedOnly)).toBe("2026-10-22");
    expect(proposedItemTime(plannedOnly)).toBeNull();

    const undatedFlight = flight({
      plannedDepartureDate: null,
      departure: { airportCode: "KIX", localDateTime: null, timeZone: null },
      arrival: { airportCode: "SFO", localDateTime: null, timeZone: null },
    });
    expect(proposedItemDate(undatedFlight)).toBeNull();
    expect(proposedItemTime(undatedFlight)).toBeNull();
  });

  it("returns empty structures when there are no pending proposals or only resolved ops", () => {
    const applied = proposal(PROP_1, [{ opId: "op-1", kind: "add_item", status: "applied", item: activity() }], {
      status: "applied",
    });
    const mixedResolved = proposal(PROP_2, [
      { opId: "op-2", kind: "add_item", status: "dismissed", item: activity() },
      { opId: "op-3", kind: "delete_item", status: "applied", itemId: ITEM_A, itemTitle: "Old", baseVersion: 1 },
    ]);

    const view = buildProposalView([applied, mixedResolved], ["2026-10-20"]);
    expect(view.tripDetailOp).toBeNull();
    expect(view.additionsByDate.size).toBe(0);
    expect(view.undatedAdditions).toEqual([]);
    expect(view.editsByItemId.size).toBe(0);
    expect(view.deletesByItemId.size).toBe(0);
    expect(view.pendingCount).toBe(0);
    expect(view.extraDates).toEqual([]);
    expect(view.summaries).toEqual([]);
  });

  it("categorizes trip details, dated/undated additions, edits, deletes, extraDates, and counts", () => {
    const p1 = proposal(
      PROP_1,
      [
        {
          opId: "td-1",
          kind: "set_trip_details",
          status: "pending",
          title: "Autumn in Kyoto",
          budget: { amount: "2500", currency: "USD" },
        },
        {
          opId: "add-late",
          kind: "add_item",
          status: "pending",
          item: activity({ title: "Nishiki Market", localDate: "2026-10-20", localTime: "12:30" }),
        },
        {
          opId: "add-unscheduled",
          kind: "add_item",
          status: "pending",
          item: activity({ title: "Souvenir shopping", localDate: "2026-10-20", localTime: null }),
        },
        {
          opId: "add-early",
          kind: "add_item",
          status: "pending",
          item: activity({ title: "Early temple walk", localDate: "2026-10-20", localTime: "07:30" }),
        },
        {
          opId: "add-extra-day",
          kind: "add_item",
          status: "pending",
          item: flight(), // departure 2026-10-19 (not in existingDays)
        },
        {
          opId: "add-undated-act",
          kind: "add_item",
          status: "pending",
          item: activity({ title: "Flexible tea ceremony", localDate: null, localTime: null }),
        },
        {
          opId: "add-undated-flight",
          kind: "add_item",
          status: "pending",
          item: flight({
            plannedDepartureDate: null,
            departure: { airportCode: "KIX", localDateTime: null, timeZone: null },
            arrival: { airportCode: "SFO", localDateTime: null, timeZone: null },
          }),
        },
        {
          opId: "upd-1",
          kind: "update_item",
          status: "pending",
          itemId: ITEM_A,
          itemTitle: "Dinner",
          baseVersion: 2,
          patch: { localTime: "19:30" },
          changes: [{ field: "localTime", before: "18:00", after: "19:30" }],
        },
        {
          opId: "del-1",
          kind: "delete_item",
          status: "pending",
          itemId: ITEM_B,
          itemTitle: "Duplicate museum",
          baseVersion: 1,
          reason: "Overlaps with afternoon tour",
        },
        {
          opId: "dismissed-op",
          kind: "add_item",
          status: "dismissed",
          item: activity({ title: "Should be ignored", localDate: "2026-10-25" }),
        },
      ],
      { summary: "Build day 1 and add flight", createdAt: "2026-10-01T10:00:00.000Z" },
    );

    const itemDates = new Map<string, string | null>([
      [ITEM_A, "2026-10-20"],
      [ITEM_B, "2026-10-21"],
    ]);

    const view = buildProposalView([p1], ["2026-10-20", "2026-10-21"], itemDates);

    expect(view.pendingCount).toBe(9);
    expect(view.tripDetailOp).toEqual({
      proposalId: PROP_1,
      op: expect.objectContaining({ opId: "td-1", title: "Autumn in Kyoto" }),
    });

    // Day 2026-10-20 additions sorted: timed ascending (07:30, 12:30), then unscheduled.
    const oct20 = view.additionsByDate.get("2026-10-20") ?? [];
    expect(oct20.map((x) => x.op.opId)).toEqual(["add-early", "add-late", "add-unscheduled"]);

    // Extra dates only include pending additions not in existingDays (and excludes dismissed op's date).
    expect(view.extraDates).toEqual(["2026-10-19"]);
    expect(view.additionsByDate.get("2026-10-19")?.map((x) => x.op.opId)).toEqual(["add-extra-day"]);

    // Undated additions split cleanly.
    expect(view.undatedAdditions.map((x) => x.op.opId)).toEqual(["add-undated-act", "add-undated-flight"]);
    expect(view.undatedOtherAdditions.map((x) => x.op.opId)).toEqual(["add-undated-act"]);
    expect(view.undatedFlightAdditions.map((x) => x.op.opId)).toEqual(["add-undated-flight"]);

    // Edits and deletes indexed by itemId.
    expect(view.editsByItemId.get(ITEM_A)?.op.opId).toBe("upd-1");
    expect(view.deletesByItemId.get(ITEM_B)?.op.opId).toBe("del-1");

    // Per-date badge counts include additions + edits + deletes on each day.
    expect(view.pendingCountByDate.get("2026-10-19")).toBe(1);
    expect(view.pendingCountByDate.get("2026-10-20")).toBe(4); // 3 additions + 1 edit on ITEM_A
    expect(view.pendingCountByDate.get("2026-10-21")).toBe(1); // 1 delete on ITEM_B

    expect(view.summaries).toEqual(["Build day 1 and add flight"]);
    expect(view.counts).toEqual({
      add: 6,
      update: 1,
      delete: 1,
      tripDetails: 1,
      checklist: 0,
      ideas: 0,
      promotions: 0,
    });
    expect(view.orderedTargets.map((t) => t.opId)).toEqual([
      "td-1",
      "add-extra-day",
      "add-early",
      "add-late",
      "add-unscheduled",
      "upd-1",
      "del-1",
      "add-undated-flight",
      "add-undated-act",
    ]);

    // When includeTripDetails is false (editor role), orderedTargets omits the owner-only banner.
    const editorView = buildProposalView([p1], ["2026-10-20", "2026-10-21"], itemDates, false);
    expect(editorView.orderedTargets.some((t) => t.opId === "td-1")).toBe(false);
    expect(editorView.orderedTargets).toHaveLength(8);
  });

  it("prefers the latest pending proposal by createdAt for trip details, edits, and deletes", () => {
    const older = proposal(
      PROP_1,
      [
        { opId: "td-old", kind: "set_trip_details", status: "pending", title: "Old Title" },
        {
          opId: "upd-old",
          kind: "update_item",
          status: "pending",
          itemId: ITEM_A,
          itemTitle: "Dinner",
          baseVersion: 1,
          patch: { localTime: "19:00" },
          changes: [{ field: "localTime", before: "18:00", after: "19:00" }],
        },
      ],
      { summary: "First pass", createdAt: "2026-10-01T10:00:00.000Z" },
    );

    const newer = proposal(
      PROP_2,
      [
        { opId: "td-new", kind: "set_trip_details", status: "pending", title: "New Title" },
        {
          opId: "upd-new",
          kind: "update_item",
          status: "pending",
          itemId: ITEM_A,
          itemTitle: "Dinner",
          baseVersion: 1,
          patch: { localTime: "20:00" },
          changes: [{ field: "localTime", before: "18:00", after: "20:00" }],
        },
      ],
      { summary: "Refined pass", createdAt: "2026-10-01T10:05:00.000Z" },
    );

    // Even when passed newest-first, createdAt ordering selects newer as latest.
    const view = buildProposalView([newer, older]);
    expect(view.tripDetailOp).toEqual({
      proposalId: PROP_2,
      op: expect.objectContaining({ opId: "td-new", title: "New Title" }),
    });
    expect(view.editsByItemId.get(ITEM_A)).toEqual({
      proposalId: PROP_2,
      op: expect.objectContaining({ opId: "upd-new" }),
    });
    expect(view.pendingCount).toBe(4);
    expect(view.summaries).toEqual(["First pass", "Refined pass"]);
  });

  it("splits day additions into timed (sorted) and unscheduled (original order)", () => {
    const entries = [
      {
        proposalId: PROP_1,
        op: {
          opId: "u1",
          kind: "add_item",
          status: "pending",
          item: activity({ title: "Unscheduled 1", localTime: null }),
        } satisfies AddItemOp,
      },
      {
        proposalId: PROP_1,
        op: {
          opId: "t2",
          kind: "add_item",
          status: "pending",
          item: activity({ title: "Lunch", localTime: "13:00" }),
        } satisfies AddItemOp,
      },
      {
        proposalId: PROP_1,
        op: {
          opId: "t1",
          kind: "add_item",
          status: "pending",
          item: activity({ title: "Coffee", localTime: "08:15" }),
        } satisfies AddItemOp,
      },
      {
        proposalId: PROP_1,
        op: {
          opId: "u2",
          kind: "add_item",
          status: "pending",
          item: activity({ title: "Unscheduled 2", localTime: null }),
        } satisfies AddItemOp,
      },
    ];

    const split = splitProposedAdditions(entries);
    expect(split.timed.map((x) => x.op.opId)).toEqual(["t1", "t2"]);
    expect(split.unscheduled.map((x) => x.op.opId)).toEqual(["u1", "u2"]);
  });

  it("ignores orphaned update_item and delete_item ops whose targets are no longer in itemDateById", () => {
    const p1 = proposal(
      PROP_1,
      [
        {
          opId: "upd-orphan",
          kind: "update_item",
          status: "pending",
          itemId: ITEM_A,
          itemTitle: "Manually deleted dinner",
          baseVersion: 1,
          patch: { localTime: "20:00" },
          changes: [{ field: "localTime", before: "19:00", after: "20:00" }],
        },
        {
          opId: "del-orphan",
          kind: "delete_item",
          status: "pending",
          itemId: ITEM_B,
          itemTitle: "Already removed tour",
          baseVersion: 1,
        },
      ],
      { summary: "Clean up old items" },
    );

    const view = buildProposalView([p1], ["2026-10-20"], new Map());
    expect(view.pendingCount).toBe(0);
    expect(view.editsByItemId.size).toBe(0);
    expect(view.deletesByItemId.size).toBe(0);
    expect(view.summaries).toEqual([]);
  });

  it("extracts pending add_checklist_items, add_ideas, and promote_idea ops with view targets", () => {
    const p1 = proposal(
      PROP_1,
      [
        {
          opId: "chk-1",
          kind: "add_checklist_items",
          status: "pending",
          items: [
            { category: "documents", label: "Passport", note: null },
            { category: "gear", label: "Rain jacket", note: "Packable" },
          ],
        },
        {
          opId: "idea-1",
          kind: "add_ideas",
          status: "pending",
          items: [
            {
              type: "meal",
              title: "Nishiki ramen",
              location: "Kyoto",
              notes: "Lunch backup",
              estimatedPrice: { amount: "1500", currency: "JPY" },
            },
          ],
        },
        {
          opId: "promo-1",
          kind: "promote_idea",
          status: "pending",
          ideaId: ITEM_A,
          ideaTitle: "Philosopher's Path",
          localDate: "2026-10-20",
          localTime: "10:00",
          durationMinutes: 90,
          bookingStatus: "not_required",
        },
      ],
      { summary: "Prep and ideas" },
    );

    const view = buildProposalView([p1], ["2026-10-20"]);
    expect(view.pendingCount).toBe(3);
    expect(view.checklistOps).toHaveLength(1);
    expect(view.ideaOps).toHaveLength(1);
    expect(view.promoteIdeaOps).toHaveLength(1);
    expect(view.counts).toMatchObject({ checklist: 2, ideas: 1, promotions: 1 });
    expect(view.orderedTargets.map((t) => ({ opId: t.opId, view: t.view }))).toEqual([
      { opId: "idea-1", view: "ideas" },
      { opId: "promo-1", view: "ideas" },
      { opId: "chk-1", view: "prep" },
    ]);
  });

  it("builds grouped overviewGroups in visual order with jump refs, counts, removal flags, and editor role filtering", () => {
    const p1 = proposal(
      PROP_1,
      [
        {
          opId: "td-1",
          kind: "set_trip_details",
          status: "pending",
          title: "Kyoto Autumn",
          budget: { amount: "4000", currency: "USD" },
        },
        {
          opId: "d1-add",
          kind: "add_item",
          status: "pending",
          item: activity({ title: "Day 1 Shrine", localDate: "2026-10-20", localTime: "08:30" }),
        },
        {
          opId: "d1-upd",
          kind: "update_item",
          status: "pending",
          itemId: ITEM_A,
          itemTitle: "Day 1 Lunch",
          baseVersion: 1,
          patch: { localTime: "12:30" },
          changes: [],
        },
        {
          opId: "d1-del",
          kind: "delete_item",
          status: "pending",
          itemId: ITEM_B,
          itemTitle: "Day 1 Old Stop",
          baseVersion: 1,
          reason: "Skip",
        },
        {
          opId: "d2-add",
          kind: "add_item",
          status: "pending",
          item: activity({ title: "Day 2 Market", localDate: "2026-10-21", localTime: "10:00" }),
        },
        {
          opId: "undated-add",
          kind: "add_item",
          status: "pending",
          item: activity({ title: "Flexible Walk", localDate: null, localTime: null }),
        },
        {
          opId: "idea-1",
          kind: "add_ideas",
          status: "pending",
          items: [{ type: "meal", title: "Udon Shop", location: "Kyoto", notes: null, estimatedPrice: null }],
        },
        {
          opId: "chk-1",
          kind: "add_checklist_items",
          status: "pending",
          items: [{ category: "tech", label: "Power bank", note: null }],
        },
      ],
      { summary: "Full refresh" },
    );
    const itemDates = new Map<string, string | null>([
      [ITEM_A, "2026-10-20"],
      [ITEM_B, "2026-10-20"],
    ]);

    const ownerView = buildProposalView([p1], ["2026-10-20", "2026-10-21"], itemDates, true, (d) => ({
      title: d === "2026-10-20" ? "Day 01 · Tue 20 Oct" : "Day 02 · Wed 21 Oct",
      shortLabel: d === "2026-10-20" ? "Day 1" : "Day 2",
    }));
    expect(ownerView.overviewGroups.map((g) => g.id)).toEqual([
      "trip-details",
      "day:2026-10-20",
      "day:2026-10-21",
      "undated",
      "ideas",
      "prep",
    ]);

    const day1 = ownerView.overviewGroups.find((g) => g.id === "day:2026-10-20")!;
    expect(day1.title).toBe("Day 01 · Tue 20 Oct");
    expect(day1.shortLabel).toBe("Day 1");
    expect(day1.subtitle).toBe("+1 new · 1 edit · 1 delete");
    expect(day1.hasDestructive).toBe(true);
    expect(day1.items.map((i) => ({ opId: i.opId, badge: i.badge, destructive: i.destructive }))).toEqual([
      { opId: "d1-add", badge: "New", destructive: false },
      { opId: "d1-upd", badge: "Edit", destructive: false },
      { opId: "d1-del", badge: "Remove", destructive: true },
    ]);
    expect(day1.applicableItems.map((i) => i.opId)).toEqual(["d1-add", "d1-upd", "d1-del"]);

    const ideasGroup = ownerView.overviewGroups.find((g) => g.id === "ideas")!;
    expect(ideasGroup.items[0]).toMatchObject({
      opId: "idea-1",
      view: "ideas",
      selector: '[data-proposed-ideas="idea-1"]',
    });
    const prepGroup = ownerView.overviewGroups.find((g) => g.id === "prep")!;
    expect(prepGroup.items[0]).toMatchObject({
      opId: "chk-1",
      view: "prep",
      selector: '[data-proposed-checklist="chk-1"]',
    });

    // Non-owner editor keeps trip-details group with empty applicableItems so Overview count matches header breakdown
    const editorView = buildProposalView([p1], ["2026-10-20", "2026-10-21"], itemDates, false);
    const editorTdGroup = editorView.overviewGroups.find((g) => g.id === "trip-details");
    expect(editorTdGroup).toBeDefined();
    expect(editorTdGroup?.applicableItems).toEqual([]);
    expect(editorTdGroup?.items.every((i) => i.ownerOnly)).toBe(true);
    expect(editorView.overviewGroups.map((g) => g.id)).toEqual([
      "trip-details",
      "day:2026-10-20",
      "day:2026-10-21",
      "undated",
      "ideas",
      "prep",
    ]);
  });

  it("reflects staged pre-apply edits in buildProposalView/splitProposedAdditions and parses markdown/context chips", () => {
    const p1 = proposal(PROP_1, [
      {
        opId: "op-move",
        kind: "add_item",
        status: "pending",
        item: activity({ title: "TeamLab", localDate: "2026-10-20", localTime: "10:00" }),
      },
      {
        opId: "op-prep",
        kind: "add_checklist_items",
        status: "pending",
        items: [
          { category: "documents", label: "Passport", note: null },
          { category: "tech", label: "Adapter", note: null },
        ],
      },
    ]);
    const stagedEdits: Record<string, ApplyProposalOverride> = {
      "op-move": {
        item: activity({ title: "TeamLab Planets", localDate: "2026-10-21", localTime: "14:30" }),
      },
      "op-prep": {
        checklistItems: [{ category: "documents", label: "Passport copy", note: null }],
      },
    };
    const split = splitProposedAdditions(
      [
        { proposalId: p1.id, op: p1.ops[0] as AddItemOp },
        {
          proposalId: p1.id,
          op: {
            opId: "op-earlier",
            kind: "add_item",
            status: "pending",
            item: activity({ title: "Coffee", localDate: "2026-10-21", localTime: "15:00" }),
          },
        },
      ],
      stagedEdits,
    );
    expect(split.timed.map((e) => e.op.opId)).toEqual(["op-move", "op-earlier"]);

    const view = buildProposalView([p1], ["2026-10-20", "2026-10-21"], new Map(), true, undefined, stagedEdits);
    expect(view.pendingCountByDate.get("2026-10-20")).toBeUndefined();
    expect(view.pendingCountByDate.get("2026-10-21")).toBe(1);
    const day2Target = view.orderedTargets.find((t) => t.opId === "op-move");
    expect(day2Target?.proposalId).toBe(p1.id);
    expect(day2Target?.label).toBe("TeamLab Planets");
    expect(view.orderedTargets.find((t) => t.opId === "op-prep")?.label).toBe("Proposed packing items (1)");

    // MessageBody pure parser: italics, blockquotes, and mid-stream unclosed bold
    const blocks = parseMessageBlocks("> Quoted suggestion\n> Line two\n\nNormal *italic* and **bold**");
    expect(blocks[0]).toEqual({ kind: "quote", lines: ["Quoted suggestion", "Line two"] });
    expect(tokenizeMessageInline("Try *ramen* and **Gion**")).toEqual([
      { kind: "text", text: "Try " },
      { kind: "em", text: "ramen" },
      { kind: "text", text: " and " },
      { kind: "strong", text: "Gion" },
    ]);
    expect(tokenizeMessageInline("Working on **Day 2", true)).toEqual([
      { kind: "text", text: "Working on " },
      { kind: "strong", text: "Day 2" },
    ]);

    // User context & attachment chip parsing (including staged proposal context)
    const parsed = parseUserContext(
      `[About staged proposal "Dinner in Gion" (proposalId: ${PROP_1}, opId: op-1, kind: add_item) on 2026-10-20]\nMake this cheaper\n[Attached PDF: Ryokan.pdf]`,
    );
    expect(parsed).toEqual({
      contextLabel: "Dinner in Gion · 2026-10-20",
      attachmentLabel: "PDF: Ryokan.pdf",
      body: "Make this cheaper",
    });
    expect(parseUserContext("Check this\n[Attached booking confirmation text]")).toEqual({
      contextLabel: null,
      attachmentLabel: "Booking text",
      body: "Check this",
    });
  });
});

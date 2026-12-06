import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/server/auth/actor";
import * as chatRepo from "@/server/modules/ai/chat.repository";
import { applyProposal, dismissProposal } from "@/server/modules/ai/proposal.service";
import { createItem, updateItem } from "@/server/modules/items/items.service";
import { createIdea } from "@/server/modules/ideas/ideas.service";
import { createTrip, getTripDetail } from "@/server/modules/trips/trips.service";
import type { ApplyProposalResponse, ProposalOp } from "@/shared/ai-chat";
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

const applyRoute = await import("@/app/api/trips/[tripId]/proposals/[proposalId]/apply/route");
const dismissRoute = await import("@/app/api/trips/[tripId]/proposals/[proposalId]/dismiss/route");

const ORIGIN = "http://localhost:3000";
const postJson = (path: string, body: unknown) =>
  new Request(`${ORIGIN}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify(body),
  });
const ctx = <T extends object>(p: T) => ({ params: Promise.resolve(p) });

let owner: Actor, editor: Actor, viewer: Actor;

beforeEach(async () => {
  await reset();
  owner = await makeActor("owner@example.com", "Link");
  editor = await makeActor("editor@example.com", "Kai");
  viewer = await makeActor("viewer@example.com", "Sam");
  session.actor = null;
});

async function stageProposal(tripId: string, createdByUserId: string, ops: ProposalOp[]) {
  return chatRepo.insertProposal(testDb(), {
    tripId,
    createdByUserId,
    messageId: null,
    summary: "Batch day plan",
    ops,
  });
}

describe("batch opIds on proposal apply and dismiss (CHAT-11)", () => {
  it("applies only the targeted opIds subset, leaves other days pending, and scopes set_trip_details owner check to targets", async () => {
    const trip = await createTrip(testDb(), owner, tripInput, NOW);
    await grant(trip.id, editor, "accepted", "editor");
    await grant(trip.id, viewer, "accepted", "viewer");

    const day1Existing = await createItem(
      testDb(),
      owner,
      trip.id,
      event({ title: "Day 1 Shrine", localDate: "2026-11-16", localTime: "08:00" }),
      NOW,
    );
    const day1Old = await createItem(
      testDb(),
      owner,
      trip.id,
      event({ title: "Day 1 Bus", localDate: "2026-11-16", localTime: "10:00" }),
      NOW,
    );

    const ops: ProposalOp[] = [
      {
        opId: "op-details",
        kind: "set_trip_details",
        status: "pending",
        title: "Kyoto Autumn Retreat",
      },
      {
        opId: "op-d1-add",
        kind: "add_item",
        status: "pending",
        item: {
          type: "meal",
          bookingStatus: "not_required",
          title: "Day 1 Matcha Cafe",
          location: "Uji",
          notes: null,
          links: [],
          plannedPrice: { amount: "1200", currency: "JPY" },
          localDate: "2026-11-16",
          localTime: "11:00",
          timeZone: null,
          durationMinutes: 45,
        },
      },
      {
        opId: "op-d1-upd",
        kind: "update_item",
        status: "pending",
        itemId: day1Existing.id,
        itemTitle: day1Existing.title,
        baseVersion: day1Existing.version,
        patch: { localTime: "08:30" },
        changes: [{ field: "localTime", before: "08:00", after: "08:30" }],
      },
      {
        opId: "op-d1-del",
        kind: "delete_item",
        status: "pending",
        itemId: day1Old.id,
        itemTitle: day1Old.title,
        baseVersion: day1Old.version,
        reason: "Walk instead",
      },
      {
        opId: "op-d2-add",
        kind: "add_item",
        status: "pending",
        item: {
          type: "activity",
          bookingStatus: "not_required",
          title: "Day 2 Arashiyama Bamboo Grove",
          location: "Arashiyama",
          notes: null,
          links: [],
          plannedPrice: null,
          localDate: "2026-11-17",
          localTime: "07:30",
          timeZone: null,
          durationMinutes: 90,
        },
      },
    ];

    const proposal = await stageProposal(trip.id, owner.userId, ops);

    // Route validation rejects opId + opIds, or opIds + override, or viewer
    session.actor = editor;
    expect(
      (
        await applyRoute.POST(
          postJson(`/api/trips/${trip.id}/proposals/${proposal.id}/apply`, {
            opId: "op-d1-add",
            opIds: ["op-d1-upd"],
          }),
          ctx({ tripId: trip.id, proposalId: proposal.id }),
        )
      ).status,
    ).toBe(422);
    expect(
      (
        await applyRoute.POST(
          postJson(`/api/trips/${trip.id}/proposals/${proposal.id}/apply`, {
            opIds: ["op-d1-add"],
            override: { recordPaid: true },
          }),
          ctx({ tripId: trip.id, proposalId: proposal.id }),
        )
      ).status,
    ).toBe(422);

    // Editor CAN batch-apply Day 1's 3 ops even though op-details (set_trip_details) is in the same proposal!
    const vBefore = (await getTripDetail(testDb(), owner, trip.id, NOW)).trip.version;
    const editorRes = await applyRoute.POST(
      postJson(`/api/trips/${trip.id}/proposals/${proposal.id}/apply`, {
        opIds: ["op-d1-add", "op-d1-upd", "op-d1-del"],
      }),
      ctx({ tripId: trip.id, proposalId: proposal.id }),
    );
    expect(editorRes.status).toBe(200);
    const body = (await editorRes.json()) as ApplyProposalResponse;
    expect(body.conflicts).toEqual([]);
    expect(body.appliedItemIds).toHaveLength(3);
    expect(body.appliedItems).toHaveLength(2);
    expect(body.appliedItems?.find((i) => i.id === day1Existing.id)?.localTime).toBe("08:30");
    expect(body.appliedItems?.some((i) => i.title === "Day 1 Matcha Cafe")).toBe(true);
    expect(body.proposal.status).toBe("pending");
    expect(body.proposal.ops.find((o) => o.opId === "op-d1-add")?.status).toBe("applied");
    expect(body.proposal.ops.find((o) => o.opId === "op-d1-upd")?.status).toBe("applied");
    expect(body.proposal.ops.find((o) => o.opId === "op-d1-del")?.status).toBe("applied");
    expect(body.proposal.ops.find((o) => o.opId === "op-d2-add")?.status).toBe("pending");
    expect(body.proposal.ops.find((o) => o.opId === "op-details")?.status).toBe("pending");

    const afterDay1 = await getTripDetail(testDb(), owner, trip.id, NOW);
    expect(afterDay1.trip.version).toBe(vBefore + 1);
    expect(afterDay1.trip.title).toBe("Kyoto & Tokyo"); // set_trip_details not applied
    expect(afterDay1.items.find((i) => i.id === day1Existing.id)?.localTime).toBe("08:30");
    expect(afterDay1.items.find((i) => i.id === day1Old.id)).toBeUndefined();
    expect(afterDay1.items.some((i) => i.title === "Day 1 Matcha Cafe")).toBe(true);
    expect(afterDay1.items.some((i) => i.title === "Day 2 Arashiyama Bamboo Grove")).toBe(false);

    // Editor IS blocked with 403 if opIds explicitly includes set_trip_details
    const forbiddenDetailsRes = await applyRoute.POST(
      postJson(`/api/trips/${trip.id}/proposals/${proposal.id}/apply`, {
        opIds: ["op-details", "op-d2-add"],
      }),
      ctx({ tripId: trip.id, proposalId: proposal.id }),
    );
    expect(forbiddenDetailsRes.status).toBe(403);

    // Nonexistent opIds -> 404
    const missingRes = await applyRoute.POST(
      postJson(`/api/trips/${trip.id}/proposals/${proposal.id}/apply`, {
        opIds: ["does-not-exist"],
      }),
      ctx({ tripId: trip.id, proposalId: proposal.id }),
    );
    expect(missingRes.status).toBe(404);

    // Viewer -> 403
    session.actor = viewer;
    expect(
      (
        await applyRoute.POST(
          postJson(`/api/trips/${trip.id}/proposals/${proposal.id}/apply`, { opIds: ["op-d2-add"] }),
          ctx({ tripId: trip.id, proposalId: proposal.id }),
        )
      ).status,
    ).toBe(403);
  });

  it("handles per-op baseVersion conflicts cleanly inside batch opIds and dismisses subsets while bumping trip version", async () => {
    const trip = await createTrip(testDb(), owner, tripInput, NOW);
    await grant(trip.id, editor, "accepted", "editor");

    const itemA = await createItem(
      testDb(),
      owner,
      trip.id,
      event({ title: "Temple A", localDate: "2026-11-16", localTime: "09:00" }),
      NOW,
    );
    const itemB = await createItem(
      testDb(),
      owner,
      trip.id,
      event({ title: "Temple B", localDate: "2026-11-16", localTime: "14:00" }),
      NOW,
    );

    const proposal = await stageProposal(trip.id, owner.userId, [
      {
        opId: "op-a",
        kind: "update_item",
        status: "pending",
        itemId: itemA.id,
        itemTitle: itemA.title,
        baseVersion: itemA.version,
        patch: { localTime: "09:30" },
        changes: [{ field: "localTime", before: "09:00", after: "09:30" }],
      },
      {
        opId: "op-b",
        kind: "update_item",
        status: "pending",
        itemId: itemB.id,
        itemTitle: itemB.title,
        baseVersion: itemB.version,
        patch: { localTime: "14:30" },
        changes: [{ field: "localTime", before: "14:00", after: "14:30" }],
      },
      {
        opId: "op-c",
        kind: "add_ideas",
        status: "pending",
        items: [{ type: "activity", title: "Tea Ceremony", location: "Gion", notes: null, estimatedPrice: null }],
      },
    ]);

    // Edit itemA manually so op-a has a stale baseVersion
    await updateItem(
      testDb(),
      owner,
      trip.id,
      itemA.id,
      {
        item: event({ title: "Temple A (Edited)", localDate: "2026-11-16", localTime: "09:15" }),
        expectedVersion: itemA.version,
      },
      NOW,
    );

    const applied = await applyProposal(testDb(), owner, trip.id, proposal.id, { opIds: ["op-a", "op-b"] }, NOW);
    expect(applied.conflicts).toHaveLength(1);
    expect(applied.conflicts[0]!.opId).toBe("op-a");
    expect(applied.appliedItemIds).toEqual([itemB.id]);
    expect(applied.proposal.ops.find((o) => o.opId === "op-a")?.status).toBe("pending");
    expect(applied.proposal.ops.find((o) => o.opId === "op-b")?.status).toBe("applied");
    expect(applied.proposal.ops.find((o) => o.opId === "op-c")?.status).toBe("pending");
    expect(applied.proposal.status).toBe("pending");

    // Batch dismiss op-a and op-c -> bumps trip version and resolves proposal to "applied" (since op-b applied)
    const vBeforeDismiss = (await getTripDetail(testDb(), owner, trip.id, NOW)).trip.version;
    session.actor = editor;
    const dismissRes = await dismissRoute.POST(
      postJson(`/api/trips/${trip.id}/proposals/${proposal.id}/dismiss`, { opIds: ["op-a", "op-c"] }),
      ctx({ tripId: trip.id, proposalId: proposal.id }),
    );
    expect(dismissRes.status).toBe(200);
    const dismissed = (await dismissRes.json()) as { proposal: ApplyProposalResponse["proposal"] };
    expect(dismissed.proposal.status).toBe("applied");
    expect(dismissed.proposal.resolvedAt).not.toBeNull();
    expect(dismissed.proposal.ops.find((o) => o.opId === "op-a")?.status).toBe("dismissed");
    expect(dismissed.proposal.ops.find((o) => o.opId === "op-c")?.status).toBe("dismissed");
    expect((await getTripDetail(testDb(), owner, trip.id, NOW)).trip.version).toBe(vBeforeDismiss + 1);

    // Nonexistent opIds on dismiss -> 404
    const missingDismiss = await dismissRoute.POST(
      postJson(`/api/trips/${trip.id}/proposals/${proposal.id}/dismiss`, { opIds: ["missing"] }),
      ctx({ tripId: trip.id, proposalId: proposal.id }),
    );
    expect(missingDismiss.status).toBe(404);
  });

  it("enforces GMAIL-5 creator isolation on batch apply and batch dismiss", async () => {
    const trip = await createTrip(testDb(), owner, tripInput, NOW);
    await grant(trip.id, editor, "accepted", "editor");

    const gmailProposal = await stageProposal(trip.id, owner.userId, [
      {
        opId: "op-mail-1",
        kind: "add_item",
        status: "pending",
        item: {
          type: "lodging",
          bookingStatus: "needs_booking",
          title: "Hotel Granvia Kyoto",
          location: "Kyoto Station",
          notes: null,
          links: [],
          plannedPrice: { amount: "320", currency: "USD" },
          localDate: "2026-11-16",
          localTime: "15:00",
          timeZone: null,
          durationMinutes: null,
        },
        emailEvidence: {
          messageId: "msg-123",
          subject: "Booking Confirmation",
          sender: "reservations@granvia.example",
          date: "2026-10-01",
        },
        emailVerifiedBooking: {
          bookingStatus: "booked",
          priceLabel: "quote",
          confirmationRef: "GRV-8899",
        },
      },
      {
        opId: "op-other",
        kind: "add_ideas",
        status: "pending",
        items: [{ type: "meal", title: "Ramen Street", location: "Kyoto", notes: null, estimatedPrice: null }],
      },
    ]);

    // Editor (not the creator whose Gmail was scanned) is denied with 403 on both batch apply and batch dismiss
    await expect(
      applyProposal(testDb(), editor, trip.id, gmailProposal.id, { opIds: ["op-other"] }, NOW),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      dismissProposal(testDb(), editor, trip.id, gmailProposal.id, { opIds: ["op-other"] }, NOW),
    ).rejects.toMatchObject({ status: 403 });

    // Owner (creator) succeeds with batch dismiss of op-other then batch apply of op-mail-1
    const dRes = await dismissProposal(testDb(), owner, trip.id, gmailProposal.id, { opIds: ["op-other"] }, NOW);
    expect(dRes.proposal.status).toBe("pending");
    const aRes = await applyProposal(testDb(), owner, trip.id, gmailProposal.id, { opIds: ["op-mail-1"] }, NOW);
    expect(aRes.proposal.status).toBe("applied");
    expect(aRes.appliedItemIds).toHaveLength(1);
  });

  it("supports Milestone 15 batch overrides across add_item, update_item, checklist, ideas, promote_idea, and recordPaid with security guards", async () => {
    const trip = await createTrip(testDb(), owner, tripInput, NOW);
    await grant(trip.id, editor, "accepted", "editor");
    const existing = await createItem(
      testDb(),
      owner,
      trip.id,
      event({ title: "Original Ramen", localDate: "2026-11-16", localTime: "12:00" }),
      NOW,
    );
    const idea = await createIdea(testDb(), owner, trip.id, {
      type: "activity",
      title: "Tea Ceremony",
      location: "Uji",
      notes: null,
      links: [],
      estimatedPrice: null,
    });

    const proposal = await stageProposal(trip.id, owner.userId, [
      {
        opId: "op-add",
        kind: "add_item",
        status: "pending",
        item: {
          type: "activity",
          bookingStatus: "needs_booking",
          title: "Ryokan Stay",
          location: "Gion",
          notes: null,
          links: [],
          plannedPrice: { amount: "450", currency: "USD" },
          localDate: "2026-11-16",
          localTime: "15:00",
          timeZone: null,
          durationMinutes: null,
        },
        uploadEvidence: { kind: "pdf", label: "Ryokan.pdf" },
        emailVerifiedBooking: { bookingStatus: "booked", priceLabel: "quote", confirmationRef: "RYK-1" },
      },
      {
        opId: "op-upd",
        kind: "update_item",
        status: "pending",
        itemId: existing.id,
        itemTitle: existing.title,
        baseVersion: existing.version,
        patch: { localTime: "12:30" },
        changes: [{ field: "Time", before: "12:00", after: "12:30" }],
      },
      {
        opId: "op-chk",
        kind: "add_checklist_items",
        status: "pending",
        items: [
          { category: "documents", label: "Passport", note: null },
          { category: "tech", label: "Unwanted Adapter", note: null },
        ],
      },
      {
        opId: "op-ideas",
        kind: "add_ideas",
        status: "pending",
        items: [
          { type: "meal", title: "Matcha Cafe", location: "Uji", notes: null, estimatedPrice: null },
          { type: "other", title: "Skip This", location: null, notes: null, estimatedPrice: null },
        ],
      },
      {
        opId: "op-promo",
        kind: "promote_idea",
        status: "pending",
        ideaId: idea.id,
        ideaTitle: idea.title,
        localDate: "2026-11-17",
        localTime: "10:00",
        durationMinutes: 60,
        bookingStatus: "not_required",
      },
    ]);

    // Rejects unknown opId in overrides and mismatched override kind cleanly (422)
    await expect(
      applyProposal(
        testDb(),
        owner,
        trip.id,
        proposal.id,
        {
          opIds: ["op-chk"],
          overrides: {
            "not-in-selection": { checklistItems: [{ category: "other", label: "X", note: null }] },
          },
        },
        NOW,
      ),
    ).rejects.toMatchObject({ status: 422 });

    await expect(
      applyProposal(
        testDb(),
        owner,
        trip.id,
        proposal.id,
        {
          opIds: ["op-upd"],
          overrides: {
            "op-upd": { checklistItems: [{ category: "other", label: "Wrong kind", note: null }] },
          },
        },
        NOW,
      ),
    ).rejects.toMatchObject({ status: 422 });

    // Rejects collaborator applying verified upload/email proposal with overrides (creator-only 403)
    await expect(
      applyProposal(
        testDb(),
        editor,
        trip.id,
        proposal.id,
        { overrides: { "op-chk": { checklistItems: [{ category: "documents", label: "Passport", note: null }] } } },
        NOW,
      ),
    ).rejects.toMatchObject({ status: 403 });

    // Owner applies all pending ops with per-op overrides simultaneously
    session.actor = owner;
    const batchRes = await applyRoute.POST(
      postJson(`/api/trips/${trip.id}/proposals/${proposal.id}/apply`, {
        overrides: {
          "op-add": {
            item: {
              type: "activity",
              bookingStatus: "needs_booking",
              title: "Edited Ryokan Stay",
              location: "Gion",
              notes: null,
              links: [],
              plannedPrice: { amount: "450", currency: "USD" },
              localDate: "2026-11-16",
              localTime: "16:00",
              timeZone: null,
              durationMinutes: null,
            },
            recordPaid: true,
          },
          "op-upd": { patch: { localTime: "13:00" } },
          "op-chk": { checklistItems: [{ category: "documents", label: "Passport + copy", note: "Keep dry" }] },
          "op-ideas": {
            ideas: [
              { type: "meal", title: "Uji Matcha Parlor", location: "Uji", notes: "Afternoon", estimatedPrice: null },
            ],
          },
          "op-promo": {
            promoteIdea: {
              localDate: "2026-11-18",
              localTime: "14:00",
              durationMinutes: 90,
              bookingStatus: "needs_booking",
            },
          },
        },
      }),
      ctx({ tripId: trip.id, proposalId: proposal.id }),
    );
    expect(batchRes.status).toBe(200);
    const d = (await batchRes.json()) as ApplyProposalResponse;
    expect(d.proposal.status).toBe("applied");
    expect(new Set(d.appliedItems?.map((x) => x.title))).toEqual(
      new Set(["Edited Ryokan Stay", "Original Ramen", "Tea Ceremony"]),
    );

    const detail = await getTripDetail(testDb(), owner, trip.id, NOW);
    const addedItem = detail.items.find((i) => i.title === "Edited Ryokan Stay")!;
    expect(addedItem.bookingStatus).toBe("booked");
    expect(addedItem.confirmationRef).toBe("RYK-1");
    expect(addedItem.paidPrice).toMatchObject({ amount: "450", currency: "USD" });
    expect(detail.items.find((i) => i.id === existing.id)?.localTime).toBe("13:00");
    const promoted = detail.items.find((i) => i.title === "Tea Ceremony")!;
    expect(promoted.localDate).toBe("2026-11-18");
    expect(promoted.localTime).toBe("14:00");
    expect(promoted.bookingStatus).toBe("needs_booking");
    expect(detail.checklist.map((c) => c.label)).toEqual(["Passport + copy"]);
    expect(detail.ideas.map((i) => i.title)).toEqual(["Uji Matcha Parlor"]);
  });
});

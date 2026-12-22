import { describe, expect, it } from "vitest";
import { buildPatchFromEditedItem, mergeItemWithPatch } from "@/features/trips/ProposedItemEditor/proposed-edit";
import type { PlanItemDTO } from "@/shared/dto";

const baseItem: PlanItemDTO = {
  id: "11111111-1111-4111-8111-111111111111",
  type: "meal",
  title: "Ramen dinner",
  location: "Pontocho",
  notes: "Cash only",
  links: [],
  mapUrl: null,
  mapProvider: null,
  coordinates: null,
  bookingStatus: "not_required",
  bookingDueDate: null,
  bookingDueState: null,
  plannedPrice: { amount: "20.0000", currency: "USD", label: "estimate", source: "ai" },
  paidPrice: null,
  confirmationRef: null,
  localDate: "2026-11-16",
  localTime: "18:30",
  timeZone: null,
  timeDisambiguation: null,
  durationMinutes: 60,
  timelineDate: "2026-11-16",
  sortInstant: "2026-11-16T09:30:00.000Z",
  flightDetails: null,
  source: "manual",
  reviewedAt: null,
  outcome: null,
  version: 2,
  createdAt: "2026-10-01T00:00:00.000Z",
  updatedAt: "2026-10-01T00:00:00.000Z",
};

describe("proposed-edit helpers (edit before accepting)", () => {
  it("merges a live item with a pending AI patch and computes minimal diff patch back", () => {
    const merged = mergeItemWithPatch(baseItem, {
      localTime: "19:30",
      bookingStatus: "Needs booking",
      plannedPrice: { amount: "30", currency: "USD" },
    });
    expect(merged.type).toBe("meal");
    if (merged.type !== "flight") {
      expect(merged.localTime).toBe("19:30");
      expect(merged.bookingStatus).toBe("needs_booking");
      expect(merged.plannedPrice).toEqual({ amount: "30", currency: "USD" });
    }

    const patch = buildPatchFromEditedItem(baseItem, {
      ...merged,
      title: "Late Ramen in Gion",
      notes: "Reserve counter",
    });
    expect(patch).toEqual({
      title: "Late Ramen in Gion",
      localTime: "19:30",
      notes: "Reserve counter",
      bookingStatus: "Needs booking",
      plannedPrice: { amount: "30", currency: "USD" },
    });
  });

  it("never emits bookingStatus patch when live item is Booked (CHAT-5)", () => {
    const booked: PlanItemDTO = { ...baseItem, bookingStatus: "booked" };
    const merged = mergeItemWithPatch(booked, { notes: "Window table" });
    const patch = buildPatchFromEditedItem(booked, { ...merged, notes: "Corner booth" });
    expect(patch).toEqual({ notes: "Corner booth" });
    expect("bookingStatus" in patch).toBe(false);
  });

  it("emits links patch when links are added or removed before apply (GMAIL-6)", () => {
    const gmailLink = {
      label: "Confirmation email (Gmail)",
      url: "https://mail.google.com/mail/u/0/#inbox/abc123",
    };
    const merged = mergeItemWithPatch(baseItem, { links: [gmailLink] });
    expect(merged.links).toEqual([gmailLink]);
    expect(buildPatchFromEditedItem(baseItem, merged)).toEqual({ links: [gmailLink] });
    expect(buildPatchFromEditedItem(baseItem, { ...merged, links: [] })).toEqual({});
  });

  it("preserves plannedPrice when preservePrice is set for a verified quote matching a live estimate amount", () => {
    const merged = mergeItemWithPatch(baseItem, {
      localTime: "19:00",
      plannedPrice: { amount: "20", currency: "USD" },
    });
    expect(buildPatchFromEditedItem(baseItem, merged)).toEqual({ localTime: "19:00" });
    expect(buildPatchFromEditedItem(baseItem, merged, { preservePrice: true })).toEqual({
      localTime: "19:00",
      plannedPrice: { amount: "20", currency: "USD" },
    });
  });
});

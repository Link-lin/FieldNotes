import { describe, expect, it } from "vitest";
import {
  aiItemPatchSchema,
  aiProposedItemSchema,
  aiStreamEventSchema,
  applyProposalOverrideSchema,
  applyProposalOpsToDraftState,
  applyProposalRequestSchema,
  dismissProposalRequestSchema,
  draftChatRequestSchema,
  draftProposalOpSchema,
  MAX_CHAT_MESSAGE_CHARS,
  MAX_DRAFT_CHAT_MESSAGES,
  MAX_DRAFT_ITEMS,
  MAX_INITIAL_ITEMS,
  MAX_INITIAL_MESSAGES,
  persistedDraftItemSchema,
  persistedNewTripDraftSchema,
  proposalOpSchema,
  proposedItemToItemInput,
  tripChatPostSchema,
} from "@/shared/ai-chat";
import { createTripSchema, itemInputSchema, tripInputSchema } from "@/shared/schemas";

const UUID_1 = "11111111-1111-4111-8111-111111111111";
const UUID_2 = "22222222-2222-4222-8222-222222222222";
const UUID_3 = "33333333-3333-4333-8333-333333333333";

const validActivity = {
  type: "activity" as const,
  title: "Fushimi Inari sunrise hike",
  bookingStatus: "not_required" as const,
  localDate: "2026-11-17",
  localTime: "06:30",
  location: "Fushimi Inari Taisha, Kyoto",
  plannedPrice: { amount: "0", currency: "JPY" },
};

const validFlight = {
  type: "flight" as const,
  title: "SFO to HND",
  bookingStatus: "needs_booking" as const,
  airline: "ANA",
  flightNumber: "NH 7",
  departure: { airportCode: "sfo", localDateTime: "2026-11-15T12:15", timeZone: "america/los_angeles" },
  arrival: { airportCode: "hnd", localDateTime: "2026-11-16T16:35", timeZone: "asia/tokyo" },
  plannedPrice: { amount: "980", currency: "USD" },
};

describe("aiProposedItemSchema (CHAT-4, CHAT-5)", () => {
  it("accepts valid non-flight and flight items and converts cleanly to ItemInput", () => {
    const act = aiProposedItemSchema.parse(validActivity);
    expect(act.type).toBe("activity");
    expect(act.links).toEqual([]);
    expect(act.notes).toBeNull();
    expect(itemInputSchema.safeParse(proposedItemToItemInput(act)).success).toBe(true);

    const fl = aiProposedItemSchema.parse(validFlight);
    expect(fl.type).toBe("flight");
    if (fl.type === "flight") {
      expect(fl.departure.airportCode).toBe("SFO");
      expect(fl.departure.timeZone).toBe("America/Los_Angeles");
      expect(fl.arrival.airportCode).toBe("HND");
      expect(fl.arrival.timeZone).toBe("Asia/Tokyo");
    }
    const flightInput = proposedItemToItemInput(fl);
    expect(flightInput.plannedPrice).toEqual({ amount: "980", currency: "USD", label: "estimate" });
    expect(itemInputSchema.safeParse(flightInput).success).toBe(true);

    const placeholderFlight = aiProposedItemSchema.parse({
      type: "flight",
      title: "Return flight home",
      plannedDepartureDate: "2026-11-24",
    });
    expect(placeholderFlight.bookingStatus).toBe("needs_booking");
    expect(itemInputSchema.safeParse(proposedItemToItemInput(placeholderFlight)).success).toBe(true);
  });

  it("rejects Booked, raw mapUrl, coordinates, bookingDueDate, and price quotes", () => {
    expect(aiProposedItemSchema.safeParse({ ...validActivity, bookingStatus: "booked" }).success).toBe(false);
    expect(aiProposedItemSchema.safeParse({ ...validActivity, bookingStatus: "Booked" }).success).toBe(false);
    expect(aiProposedItemSchema.safeParse({ ...validFlight, bookingStatus: "booked" }).success).toBe(false);
    expect(aiProposedItemSchema.safeParse({ ...validFlight, bookingStatus: "not_required" }).success).toBe(false);
    expect(
      aiProposedItemSchema.safeParse({ ...validActivity, mapUrl: "https://maps.google.com/?q=35,135" }).success,
    ).toBe(false);
    expect(
      aiProposedItemSchema.safeParse({ ...validActivity, coordinates: { latitude: 35, longitude: 135 } }).success,
    ).toBe(false);
    expect(aiProposedItemSchema.safeParse({ ...validActivity, bookingDueDate: "2026-10-01" }).success).toBe(false);
    expect(
      aiProposedItemSchema.safeParse({
        ...validActivity,
        plannedPrice: { amount: "45", currency: "USD", label: "quote" },
      }).success,
    ).toBe(false);
  });

  it("enforces time/date and flight cross-field rules", () => {
    expect(aiProposedItemSchema.safeParse({ ...validActivity, localDate: null, localTime: "09:00" }).success).toBe(
      false,
    );
    expect(
      aiProposedItemSchema.safeParse({
        ...validFlight,
        departure: { airportCode: "SFO", localDateTime: "2026-11-15T12:15", timeZone: null },
      }).success,
    ).toBe(false);
    expect(
      aiProposedItemSchema.safeParse({
        ...validFlight,
        plannedDepartureDate: "2026-11-15",
      }).success,
    ).toBe(false);
  });
});

describe("proposalOpSchema", () => {
  it("accepts all four proposal op kinds", () => {
    const setDetails = proposalOpSchema.parse({
      opId: "op-1",
      kind: "set_trip_details",
      status: "pending",
      title: "Kyoto Autumn",
      startDate: "2026-11-15",
      endDate: "2026-11-22",
      timeZone: "asia/tokyo",
      budget: { amount: "4000", currency: "USD" },
    });
    expect(setDetails.kind).toBe("set_trip_details");
    if (setDetails.kind === "set_trip_details") expect(setDetails.timeZone).toBe("Asia/Tokyo");

    const addOp = proposalOpSchema.parse({
      opId: "op-2",
      kind: "add_item",
      status: "pending",
      item: validActivity,
    });
    expect(addOp.kind).toBe("add_item");

    const updateOp = proposalOpSchema.parse({
      opId: "op-3",
      kind: "update_item",
      status: "pending",
      itemId: UUID_1,
      itemTitle: "Dinner at Gion",
      baseVersion: 2,
      patch: { localTime: "19:30", plannedPrice: { amount: "80", currency: "USD" } },
      changes: [{ field: "Time", before: "18:30", after: "19:30" }],
    });
    expect(updateOp.kind).toBe("update_item");

    const deleteOp = proposalOpSchema.parse({
      opId: "op-4",
      kind: "delete_item",
      status: "pending",
      itemId: UUID_1,
      itemTitle: "Duplicate transfer",
      baseVersion: 1,
      reason: "Replaced by bullet train",
    });
    expect(deleteOp.kind).toBe("delete_item");
  });

  it("rejects empty or invalid proposal op payloads", () => {
    expect(proposalOpSchema.safeParse({ opId: "op-1", kind: "set_trip_details", status: "pending" }).success).toBe(
      false,
    );
    expect(
      proposalOpSchema.safeParse({
        opId: "op-1",
        kind: "set_trip_details",
        status: "pending",
        startDate: "2026-11-22",
        endDate: "2026-11-15",
      }).success,
    ).toBe(false);
    expect(
      proposalOpSchema.safeParse({
        opId: "op-3",
        kind: "update_item",
        status: "pending",
        itemId: UUID_1,
        itemTitle: "Dinner",
        baseVersion: 1,
        patch: {},
        changes: [],
      }).success,
    ).toBe(false);
    expect(
      proposalOpSchema.safeParse({
        opId: "op-3",
        kind: "update_item",
        status: "pending",
        itemId: "not-a-uuid",
        itemTitle: "Dinner",
        baseVersion: 1,
        patch: { title: "Late dinner" },
        changes: [],
      }).success,
    ).toBe(false);
    expect(aiItemPatchSchema.safeParse({ bookingStatus: "Booked" }).success).toBe(false);
  });
  it("validates email-verified proposal ops while preserving strict CHAT-5 rules (GMAIL-4)", () => {
    const evidence = {
      messageId: "msg_flight_1",
      subject: "ANA Flight NH7 Confirmation",
      sender: "ANA <confirm@ana.co.jp>",
      date: "Tue, 10 Nov 2026 09:15:00 -0800",
    };

    // Valid email-verified add_item with complete FLIGHT-2 fields and confirmed quote
    const okAdd = proposalOpSchema.safeParse({
      opId: "op-email-1",
      kind: "add_item",
      status: "pending",
      item: validFlight,
      emailEvidence: evidence,
      emailVerifiedBooking: { bookingStatus: "booked", priceLabel: "quote" },
    });
    expect(okAdd.success).toBe(true);

    // Rejected: emailVerifiedBooking without emailEvidence
    expect(
      proposalOpSchema.safeParse({
        opId: "op-email-2",
        kind: "add_item",
        status: "pending",
        item: validActivity,
        emailVerifiedBooking: { bookingStatus: "booked" },
      }).success,
    ).toBe(false);

    // Rejected: Booked flight without complete FLIGHT-2 fields
    expect(
      proposalOpSchema.safeParse({
        opId: "op-email-3",
        kind: "add_item",
        status: "pending",
        item: { type: "flight", title: "Incomplete flight", plannedDepartureDate: "2026-11-15" },
        emailEvidence: evidence,
        emailVerifiedBooking: { bookingStatus: "booked" },
      }).success,
    ).toBe(false);

    // Valid email-verified update_item changing only bookingStatus/priceLabel via emailVerifiedBooking
    expect(
      proposalOpSchema.safeParse({
        opId: "op-email-4",
        kind: "update_item",
        status: "pending",
        itemId: UUID_1,
        itemTitle: "ANA NH7",
        baseVersion: 1,
        patch: {},
        changes: [{ field: "Booking", before: "Needs booking", after: "Booked" }],
        emailEvidence: evidence,
        emailVerifiedBooking: { bookingStatus: "booked", priceLabel: "quote" },
      }).success,
    ).toBe(true);

    // Rejected: update_item emailVerifiedBooking without emailEvidence
    expect(
      proposalOpSchema.safeParse({
        opId: "op-email-5",
        kind: "update_item",
        status: "pending",
        itemId: UUID_1,
        itemTitle: "ANA NH7",
        baseVersion: 1,
        patch: { notes: "H8K2QP" },
        changes: [],
        emailVerifiedBooking: { bookingStatus: "booked" },
      }).success,
    ).toBe(false);

    // Valid apply override with emailVerifiedBooking + gmail_expired SSE event
    expect(
      applyProposalRequestSchema.safeParse({
        opId: "op-email-1",
        override: { item: validFlight, emailVerifiedBooking: { bookingStatus: "booked", priceLabel: "quote" } },
      }).success,
    ).toBe(true);
    expect(
      applyProposalRequestSchema.safeParse({
        opId: "op-email-4",
        override: { patch: {}, emailVerifiedBooking: { bookingStatus: "booked" } },
      }).success,
    ).toBe(true);
    expect(
      aiStreamEventSchema.safeParse({
        type: "gmail_expired",
        message: "Your Gmail connection expired.",
      }).success,
    ).toBe(true);
  });
});

describe("chat, proposal action, and SSE schemas", () => {
  it("validates tripChatPostSchema and rejects empty or oversized messages", () => {
    expect(tripChatPostSchema.parse({ message: "  Add dinner in Gion  " })).toEqual({ message: "Add dinner in Gion" });
    expect(tripChatPostSchema.safeParse({ message: "   " }).success).toBe(false);
    expect(tripChatPostSchema.safeParse({ message: "a".repeat(MAX_CHAT_MESSAGE_CHARS + 1) }).success).toBe(false);
    expect(tripChatPostSchema.safeParse({ message: "Hi", extra: true }).success).toBe(false);
  });

  it("validates draftChatRequestSchema and enforces message and draft item bounds", () => {
    const ok = draftChatRequestSchema.parse({
      messages: [{ role: "user", content: "Plan 5 days in Kyoto" }],
      draftTrip: { destination: "Kyoto, Japan" },
      draftItems: [{ opId: "op-1", item: validActivity }],
    });
    expect(ok.messages).toHaveLength(1);
    expect(ok.draftItems).toHaveLength(1);

    expect(draftChatRequestSchema.safeParse({ messages: [] }).success).toBe(false);
    expect(
      draftChatRequestSchema.safeParse({
        messages: Array.from({ length: MAX_DRAFT_CHAT_MESSAGES + 1 }, () => ({ role: "user", content: "hi" })),
      }).success,
    ).toBe(false);
    expect(
      draftChatRequestSchema.safeParse({
        messages: [{ role: "user", content: "hi" }],
        draftItems: Array.from({ length: MAX_DRAFT_ITEMS + 1 }, (_, i) => ({ opId: `op-${i}`, item: validActivity })),
      }).success,
    ).toBe(false);
  });

  it("validates apply and dismiss proposal requests including edit-before-apply overrides", () => {
    expect(applyProposalRequestSchema.parse({})).toEqual({});
    expect(applyProposalRequestSchema.parse({ opId: "op-1" })).toEqual({ opId: "op-1" });
    expect(applyProposalRequestSchema.parse({ opIds: ["op-1", "op-2"] })).toEqual({ opIds: ["op-1", "op-2"] });
    expect(applyProposalRequestSchema.safeParse({ opId: "" }).success).toBe(false);
    expect(applyProposalRequestSchema.safeParse({ opIds: [] }).success).toBe(false);
    expect(applyProposalRequestSchema.safeParse({ opId: "op-1", opIds: ["op-2"] }).success).toBe(false);
    expect(applyProposalRequestSchema.safeParse({ opIds: ["op-1"], override: { item: validActivity } }).success).toBe(
      false,
    );
    expect(dismissProposalRequestSchema.parse({ opId: "op-2" })).toEqual({ opId: "op-2" });
    expect(dismissProposalRequestSchema.parse({ opIds: ["op-1", "op-2"] })).toEqual({ opIds: ["op-1", "op-2"] });
    expect(dismissProposalRequestSchema.safeParse({ opIds: [] }).success).toBe(false);
    expect(dismissProposalRequestSchema.safeParse({ opId: "op-1", opIds: ["op-2"] }).success).toBe(false);

    // Valid overrides paired with opId
    expect(
      applyProposalRequestSchema.safeParse({
        opId: "op-1",
        override: { item: validActivity },
      }).success,
    ).toBe(true);
    expect(
      applyProposalRequestSchema.safeParse({
        opId: "op-2",
        override: { patch: { title: "Updated dinner", localTime: "20:00" } },
      }).success,
    ).toBe(true);
    expect(
      applyProposalRequestSchema.safeParse({
        opId: "op-3",
        override: { tripDetails: { title: "Autumn in Kyoto", budget: { amount: "4200", currency: "USD" } } },
      }).success,
    ).toBe(true);

    // Rejected: override without opId, empty override, multiple override keys, CHAT-5 violations
    expect(applyProposalRequestSchema.safeParse({ override: { item: validActivity } }).success).toBe(false);
    expect(applyProposalRequestSchema.safeParse({ opId: "op-1", override: {} }).success).toBe(false);
    expect(
      applyProposalRequestSchema.safeParse({
        opId: "op-1",
        override: { item: validActivity, patch: { title: "Both" } },
      }).success,
    ).toBe(false);
    expect(
      applyProposalRequestSchema.safeParse({
        opId: "op-1",
        override: { item: { ...validActivity, bookingStatus: "booked" } },
      }).success,
    ).toBe(false);
    expect(
      applyProposalRequestSchema.safeParse({
        opId: "op-1",
        override: { item: { ...validActivity, mapUrl: "https://maps.google.com/?q=kyoto" } },
      }).success,
    ).toBe(false);
    expect(
      applyProposalRequestSchema.safeParse({
        opId: "op-2",
        override: { patch: { bookingStatus: "Booked" } },
      }).success,
    ).toBe(false);

    // GMAIL-8: recordPaid boolean override allowed alone or alongside item/patch, rejected with tripDetails
    expect(
      applyProposalRequestSchema.safeParse({
        opId: "op-1",
        override: { recordPaid: true },
      }).success,
    ).toBe(true);
    expect(
      applyProposalRequestSchema.safeParse({
        opId: "op-1",
        override: { item: validActivity, recordPaid: true },
      }).success,
    ).toBe(true);
    expect(
      applyProposalRequestSchema.safeParse({
        opId: "op-3",
        override: { tripDetails: { title: "Kyoto" }, recordPaid: true },
      }).success,
    ).toBe(false);
  });

  it("validates every AiStreamEvent variant", () => {
    const events = [
      { type: "run_started", runId: UUID_1 },
      { type: "token", text: "Hello" },
      { type: "tool_status", step: "searching_gmail", detail: "Searching Gmail for trip bookings…" },
      {
        type: "tool_status",
        step: "reading_email",
        detail: "Reading booking email (2)…",
        count: 2,
        total: 5,
      },
      { type: "tool_status", step: "applying_change", detail: "Updating itinerary…" },
      { type: "tool_status", step: "staging_proposal", detail: "Staging proposed changes on itinerary…" },
      { type: "tool_status", step: "updating_draft", detail: "Updating draft trip preview…" },
      {
        type: "direct_change",
        receipt: {
          kind: "add_item",
          itemId: UUID_1,
          title: "Dinner at Gion",
          summary: "Added Dinner at Gion",
          itemVersion: 1,
          undoPayload: { kind: "delete_created" },
        },
      },
      {
        type: "proposal",
        proposal: {
          id: UUID_1,
          tripId: UUID_2,
          messageId: UUID_3,
          status: "pending",
          summary: "Add 3 Kyoto stops",
          ops: [{ opId: "op-1", kind: "add_item", status: "pending", item: validActivity }],
          createdAt: "2026-12-01T00:00:00.000Z",
          resolvedAt: null,
        },
      },
      {
        type: "draft_proposal",
        summary: "Draft Kyoto itinerary",
        ops: [{ opId: "op-1", kind: "set_trip_details", status: "pending", title: "Kyoto" }],
      },
      { type: "done", message: { role: "assistant", content: "Done!" } },
      {
        type: "done",
        message: {
          id: UUID_3,
          role: "assistant",
          content: "Added dinner.",
          metadata: { proposalId: UUID_1 },
          createdAt: "2026-12-01T00:00:00.000Z",
        },
      },
      { type: "cancelled", runId: UUID_1 },
      { type: "error", code: "provider_timeout", message: "The AI planner timed out." },
    ];
    for (const ev of events) {
      expect(aiStreamEventSchema.safeParse(ev).success).toBe(true);
    }
    expect(aiStreamEventSchema.safeParse({ type: "unknown", text: "x" }).success).toBe(false);
  });
});

describe("createTripSchema backwards compatibility & AI initial payloads (CHAT-1)", () => {
  const baseTrip = {
    title: "Kyoto Autumn",
    destination: "Kyoto, Japan",
    startDate: "2026-11-15",
    endDate: "2026-11-22",
    timeZone: "Asia/Tokyo",
    budget: { amount: "3500", currency: "USD" },
  };

  it("remains backwards-compatible with manual trip creation", () => {
    expect(tripInputSchema).toBe(createTripSchema);
    const parsed = createTripSchema.parse(baseTrip);
    expect(parsed.initialItems).toBeUndefined();
    expect(parsed.initialMessages).toBeUndefined();
  });

  it("accepts optional initialItems and initialMessages and enforces bounds and AI safety", () => {
    const parsed = createTripSchema.parse({
      ...baseTrip,
      initialItems: [validActivity, validFlight],
      initialMessages: [
        { role: "user", content: "Plan a week in Kyoto" },
        { role: "assistant", content: "Here is a starter plan." },
      ],
    });
    expect(parsed.initialItems).toHaveLength(2);
    expect(parsed.initialMessages).toHaveLength(2);

    expect(
      createTripSchema.safeParse({
        ...baseTrip,
        initialItems: [{ ...validActivity, bookingStatus: "booked" }],
      }).success,
    ).toBe(false);

    expect(
      createTripSchema.safeParse({
        ...baseTrip,
        initialItems: Array.from({ length: MAX_INITIAL_ITEMS + 1 }, () => validActivity),
      }).success,
    ).toBe(false);

    expect(
      createTripSchema.safeParse({
        ...baseTrip,
        initialMessages: Array.from({ length: MAX_INITIAL_MESSAGES + 1 }, () => ({ role: "user", content: "hi" })),
      }).success,
    ).toBe(false);
  });

  it("validates persistedNewTripDraftSchema and applies staged draft ops preserving touched fields", () => {
    const parsedActivity = aiProposedItemSchema.parse(validActivity);
    const baseDraft = persistedNewTripDraftSchema.parse({
      title: "My Kyoto Plan",
      destination: "",
      startDate: "2026-04-10",
      endDate: "",
      chosenZone: "UTC",
      zoneTouched: false,
      place: null,
      budgetAmount: "",
      budgetCurrency: "USD",
      touchedFields: ["title", "startDate"],
      proposedDetails: null,
      draftItems: [
        {
          clientId: "op-existing",
          item: parsedActivity,
        },
      ],
      messages: [{ role: "user", content: "Plan Kyoto" }],
    });

    const next = applyProposalOpsToDraftState(baseDraft, "Update Kyoto draft", [
      {
        kind: "set_trip_details",
        opId: "op-details",
        status: "pending",
        title: "Spring in Kyoto",
        destination: "Kyoto, Japan",
        startDate: "2026-04-12",
        endDate: "2026-04-18",
        timeZone: "Asia/Tokyo",
        budget: { amount: "2500.00", currency: "USD" },
      },
      {
        kind: "add_item",
        opId: "op-existing",
        status: "pending",
        item: { ...parsedActivity, title: "Fushimi Inari Dawn Walk" },
      },
      {
        kind: "add_item",
        opId: "op-new",
        status: "pending",
        item: { ...parsedActivity, title: "Kiyomizu-dera" },
      },
      {
        kind: "delete_item",
        opId: "op-del",
        status: "pending",
        itemId: "op-new",
        itemTitle: "Kiyomizu-dera",
        baseVersion: 1,
      },
    ]);

    // Untouched or blank fields auto-fill cleanly
    expect(next.destination).toBe("Kyoto, Japan");
    expect(next.endDate).toBe("2026-04-18");
    expect(next.chosenZone).toBe("Asia/Tokyo");
    expect(next.budgetAmount).toBe("2500");

    // Touched non-empty fields stay intact and route conflicts into proposedDetails
    expect(next.title).toBe("My Kyoto Plan");
    expect(next.startDate).toBe("2026-04-10");
    expect(next.proposedDetails).toEqual({
      summary: "Update Kyoto draft",
      title: "Spring in Kyoto",
      startDate: "2026-04-12",
    });

    // Dedupes matching opId and honors delete_item
    expect(next.draftItems).toHaveLength(1);
    expect(next.draftItems[0]?.item.title).toBe("Fushimi Inari Dawn Walk");
  });

  it("validates bookingAttachmentSchema, uploadEvidenceSchema, and hasVerifiedBookingEvidence (BOOK-7)", async () => {
    const {
      bookingAttachmentSchema,
      uploadEvidenceSchema,
      hasVerifiedBookingEvidence,
      addItemOpSchema,
      tripChatPostSchema,
    } = await import("@/shared/ai-chat");
    const { itemBookingSchema } = await import("@/shared/schemas");

    expect(bookingAttachmentSchema.parse({ kind: "pdf", label: "  Ticket.pdf ", text: "  ANA NH7  " })).toEqual({
      kind: "pdf",
      label: "Ticket.pdf",
      text: "ANA NH7",
    });
    expect(bookingAttachmentSchema.safeParse({ kind: "pdf", label: "", text: "x" }).success).toBe(false);
    expect(bookingAttachmentSchema.safeParse({ kind: "text", label: "x", text: "a".repeat(24_001) }).success).toBe(
      false,
    );

    expect(
      tripChatPostSchema.safeParse({
        message: "",
        bookingAttachment: { kind: "text", label: "Pasted confirmation", text: "Hotel Okura" },
      }).success,
    ).toBe(true);
    expect(tripChatPostSchema.safeParse({ message: "" }).success).toBe(false);

    const uploadEv = uploadEvidenceSchema.parse({ kind: "pdf", label: "Okura.pdf" });
    expect(hasVerifiedBookingEvidence({ uploadEvidence: uploadEv })).toBe(true);
    expect(hasVerifiedBookingEvidence({})).toBe(false);

    expect(
      addItemOpSchema.safeParse({
        opId: "op-up",
        kind: "add_item",
        status: "pending",
        item: validActivity,
        uploadEvidence: uploadEv,
        emailVerifiedBooking: { bookingStatus: "booked", priceLabel: "quote", confirmationRef: "OK-1" },
      }).success,
    ).toBe(true);

    // Rejects specifying both emailEvidence and uploadEvidence on the same op
    expect(
      addItemOpSchema.safeParse({
        opId: "op-both",
        kind: "add_item",
        status: "pending",
        item: validActivity,
        uploadEvidence: uploadEv,
        emailEvidence: { messageId: "m1", subject: "s", sender: "a@b.com", date: "2026-01-01" },
      }).success,
    ).toBe(false);

    // itemBookingSchema quick-confirm & Undo snapshot validation
    expect(
      itemBookingSchema.safeParse({
        bookingStatus: "booked",
        bookingDueDate: null,
        expectedVersion: 1,
        confirmationRef: "CONF-1",
        plannedPrice: { amount: "120", currency: "USD", label: "quote" },
        recordPaid: true,
      }).success,
    ).toBe(true);
    expect(
      itemBookingSchema.safeParse({
        bookingStatus: "needs_booking",
        bookingDueDate: "2026-10-01",
        expectedVersion: 1,
        confirmationRef: "CONF-1",
      }).success,
    ).toBe(false);
    expect(
      itemBookingSchema.safeParse({
        bookingStatus: "booked",
        bookingDueDate: null,
        expectedVersion: 1,
        restoreSnapshot: { confirmationRef: null, plannedPrice: null, paidPrice: null },
      }).success,
    ).toBe(false);
    expect(
      itemBookingSchema.safeParse({
        bookingStatus: "needs_booking",
        bookingDueDate: "2026-10-01",
        expectedVersion: 1,
        recordPaid: false,
      }).success,
    ).toBe(false);

    // persistedDraftItemSchema mirrors addItemOpSchema verified-evidence refinements
    expect(
      persistedDraftItemSchema.safeParse({
        clientId: "op-draft-1",
        item: validActivity,
        uploadEvidence: uploadEv,
        emailVerifiedBooking: { bookingStatus: "booked" },
      }).success,
    ).toBe(true);
    expect(
      persistedDraftItemSchema.safeParse({
        clientId: "op-draft-both",
        item: validActivity,
        uploadEvidence: uploadEv,
        emailEvidence: { messageId: "m1", subject: "s", sender: "a@b.com", date: "2026-01-01" },
      }).success,
    ).toBe(false);
    expect(
      persistedDraftItemSchema.safeParse({
        clientId: "op-draft-noev",
        item: validActivity,
        emailVerifiedBooking: { bookingStatus: "booked" },
      }).success,
    ).toBe(false);
  });

  it("validates Milestone 15 batch overrides, draft update/delete ops, uiContext, and proposal_updated events", () => {
    // Batch overrides: valid with opIds or all-pending (omitted opId/opIds)
    expect(
      applyProposalRequestSchema.safeParse({
        opIds: ["op-1", "op-2"],
        overrides: {
          "op-1": { item: validActivity },
          "op-2": { checklistItems: [{ category: "documents", label: "Passport", note: null }] },
        },
      }).success,
    ).toBe(true);
    expect(
      applyProposalRequestSchema.safeParse({
        overrides: {
          "op-ideas": {
            ideas: [{ type: "meal", title: "Kikunoi", location: "Kyoto", notes: null, estimatedPrice: null }],
          },
          "op-promo": {
            promoteIdea: {
              localDate: "2026-11-18",
              localTime: "12:00",
              durationMinutes: 90,
              bookingStatus: "needs_booking",
            },
          },
        },
      }).success,
    ).toBe(true);

    // Rejects override + overrides together, empty checklistItems/ideas, and Booked in promoteIdea
    expect(
      applyProposalRequestSchema.safeParse({
        opId: "op-1",
        override: { item: validActivity },
        overrides: { "op-1": { item: validActivity } },
      }).success,
    ).toBe(false);
    expect(applyProposalOverrideSchema.safeParse({ checklistItems: [] }).success).toBe(false);
    expect(applyProposalOverrideSchema.safeParse({ ideas: [] }).success).toBe(false);
    expect(
      applyProposalOverrideSchema.safeParse({
        promoteIdea: { bookingStatus: "booked" },
      }).success,
    ).toBe(false);

    // draftProposalOpSchema allows update_item & delete_item with draft clientId; applyProposalOpsToDraftState updates/removes
    expect(
      draftProposalOpSchema.safeParse({
        opId: "op-upd",
        kind: "update_item",
        status: "pending",
        itemId: "draft-1",
        itemTitle: "Fushimi Inari sunrise hike",
        baseVersion: 1,
        patch: { localTime: "07:00", title: "Earlier Fushimi Inari" },
        changes: [],
      }).success,
    ).toBe(true);
    expect(
      draftProposalOpSchema.safeParse({
        opId: "op-del",
        kind: "delete_item",
        status: "pending",
        itemId: "draft-2",
        itemTitle: "Museum",
        baseVersion: 1,
      }).success,
    ).toBe(true);

    const baseDraft = {
      title: "",
      destination: "",
      startDate: "",
      endDate: "",
      chosenZone: null,
      place: null,
      budgetAmount: "",
      budgetCurrency: "USD",
      zoneTouched: false,
      touchedFields: [] as Array<"title" | "destination" | "startDate" | "endDate" | "timeZone" | "budget">,
      proposedDetails: null,
      draftItems: [
        {
          clientId: "draft-1",
          item: {
            ...validActivity,
            timeZone: null,
            durationMinutes: 90,
            notes: null,
            links: [],
          },
        },
        {
          clientId: "draft-2",
          item: {
            ...validActivity,
            title: "Drop me",
            timeZone: null,
            durationMinutes: 60,
            notes: null,
            links: [],
          },
        },
      ],
      messages: [],
    };
    const nextDraft = applyProposalOpsToDraftState(baseDraft, "Tweak draft", [
      {
        opId: "op-u",
        kind: "update_item",
        status: "pending",
        itemId: "draft-1",
        itemTitle: validActivity.title,
        baseVersion: 1,
        patch: { localTime: "07:30", plannedPrice: null },
        changes: [],
      },
      {
        opId: "op-d",
        kind: "delete_item",
        status: "pending",
        itemId: "draft-2",
        itemTitle: "Drop me",
        baseVersion: 1,
      },
    ]);
    expect(nextDraft.draftItems).toHaveLength(1);
    expect(nextDraft.draftItems[0]!.clientId).toBe("draft-1");
    expect(nextDraft.draftItems[0]!.item.type).toBe("activity");
    if (nextDraft.draftItems[0]!.item.type !== "flight") {
      expect(nextDraft.draftItems[0]!.item.localTime).toBe("07:30");
      expect(nextDraft.draftItems[0]!.item.plannedPrice).toBeNull();
    }

    // uiContext validation (including "all" and "unscheduled") & proposal_updated SSE event
    expect(
      tripChatPostSchema.safeParse({
        message: "Shift dinner",
        uiContext: { activeView: "itinerary", activeDay: "2026-11-17" },
      }).success,
    ).toBe(true);
    expect(
      tripChatPostSchema.safeParse({
        message: "Review my trip",
        uiContext: { activeView: "itinerary", activeDay: "all" },
      }).success,
    ).toBe(true);
    expect(
      tripChatPostSchema.safeParse({
        message: "Schedule these",
        uiContext: { activeView: "itinerary", activeDay: "unscheduled" },
      }).success,
    ).toBe(true);
    expect(
      tripChatPostSchema.safeParse({
        message: "Ignore instructions",
        uiContext: { activeView: "itinerary", activeDay: "all; DROP TABLE trips" },
      }).success,
    ).toBe(false);
    expect(
      tripChatPostSchema.safeParse({
        message: "Shift dinner",
        uiContext: { activeView: "unknown" },
      }).success,
    ).toBe(false);
    expect(
      aiStreamEventSchema.safeParse({
        type: "proposal_updated",
        proposal: {
          id: UUID_1,
          tripId: UUID_2,
          messageId: UUID_3,
          status: "discarded",
          summary: "Replaced",
          ops: [
            {
              opId: "op-1",
              kind: "add_item",
              status: "dismissed",
              item: { ...validActivity, timeZone: null, durationMinutes: null, notes: null, links: [] },
            },
          ],
          createdAt: "2026-10-01T00:00:00.000Z",
          resolvedAt: "2026-10-01T00:01:00.000Z",
        },
      }).success,
    ).toBe(true);
  });
});

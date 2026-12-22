import { describe, expect, it } from "vitest";
import type { PlanItemRow, TripIdeaRow, TripRow } from "@/server/core/db/schema";
import { buildTripContext } from "@/server/modules/ai/context";
import {
  buildGmailDeepLink,
  validateDraftProposalArgs,
  validateSmallChangeArgs,
  validateTripProposalArgs,
} from "@/server/modules/ai/tools";
import { extractPdfAttachments } from "@/server/modules/gmail/scrub";
import { ideaDto } from "@/server/modules/ideas/ideas.mapper";
import { itemDto } from "@/server/modules/items/items.mapper";
import { bookingReminderEmail } from "@/server/modules/reminders/reminders.email";
import { classifyBookingReminder } from "@/server/modules/reminders/reminders.service";
import { paidTotalsOf } from "@/server/modules/trips/trips.mapper";
import type { EmailEvidence } from "@/shared/ai-chat";
import type { ChecklistItemDTO, PlanItemDTO, TripIdeaDTO } from "@/shared/dto";
import { addExactDecimals } from "@/shared/money";
import {
  accountPreferencesPatchSchema,
  checklistCreateSchema,
  checklistPatchSchema,
  createTripSchema,
  ideaCreateSchema,
  ideaPatchSchema,
  ideaPromoteSchema,
  itemInputSchema,
  paidPriceSchema,
} from "@/shared/schemas";

const BASE_TRIP: TripRow = {
  id: "11111111-1111-4111-8111-111111111111",
  owner_user_id: "22222222-2222-4222-8222-222222222222",
  title: "Kyoto Autumn",
  destination: "Kyoto, Japan",
  atlas_latitude: null,
  atlas_longitude: null,
  atlas_source: null,
  start_date: "2026-11-15",
  end_date: "2026-11-20",
  time_zone: "Asia/Tokyo",
  budget_amount: "3500.0000",
  budget_currency: "USD",
  cover_hash: null,
  cover_width: null,
  cover_height: null,
  version: 1,
  created_at: new Date("2026-09-01T00:00:00Z"),
  updated_at: new Date("2026-09-01T00:00:00Z"),
};

function makeItemRow(over: Partial<PlanItemRow> = {}): PlanItemRow {
  return {
    id: "33333333-3333-4333-8333-333333333333",
    trip_id: BASE_TRIP.id,
    type: "lodging",
    title: "Hotel Okura Kyoto",
    location: "Kyoto",
    notes: "Check-in after 3 PM",
    links: [],
    map_url: null,
    latitude: null,
    longitude: null,
    pin_source: null,
    source: "manual",
    reviewed_at: null,
    outcome: null,
    person_edited_at: null,
    is_copy: false,
    local_date: "2026-11-15",
    local_time: "15:00:00",
    time_zone: null,
    time_disambiguation: null,
    duration_minutes: 1440,
    planned_departure_date: null,
    airline: null,
    flight_number: null,
    departure_airport_code: null,
    departure_local_datetime: null,
    departure_time_zone: null,
    departure_disambiguation: null,
    arrival_airport_code: null,
    arrival_local_datetime: null,
    arrival_time_zone: null,
    arrival_disambiguation: null,
    booking_status: "needs_booking",
    booking_due_date: "2026-10-01",
    planned_amount: "420.0000",
    planned_currency: "USD",
    price_label: "estimate",
    price_source: "owner",
    paid_amount: null,
    paid_currency: null,
    paid_date: null,
    paid_by_user_id: null,
    confirmation_ref: null,
    deleted_at: null,
    version: 1,
    created_at: new Date("2026-09-01T00:00:00Z"),
    updated_at: new Date("2026-09-01T00:00:00Z"),
    ...over,
  };
}

function makeIdeaRow(over: Partial<TripIdeaRow> = {}): TripIdeaRow {
  return {
    id: "44444444-4444-4444-8444-444444444444",
    trip_id: BASE_TRIP.id,
    type: "meal",
    title: "Nishiki Market food walk",
    location: "Nishiki Market, Kyoto",
    notes: "Try matcha soft serve",
    links: [{ label: "Guide", url: "https://example.com/nishiki" }],
    estimated_amount: "25.50",
    estimated_currency: "USD",
    source: "manual",
    created_at: new Date("2026-09-02T00:00:00Z"),
    updated_at: new Date("2026-09-02T00:00:00Z"),
    ...over,
  };
}

describe("exact decimal addition and paidTotalsOf (BUDGET-8)", () => {
  it("adds decimals exactly with zero floating-point drift", () => {
    expect(addExactDecimals("0.1", "0.2")).toBe("0.3");
    expect(addExactDecimals("199.99", "0.01")).toBe("200");
    expect(addExactDecimals("123456789012.34", "0.66")).toBe("123456789013");
    expect(addExactDecimals("15000", "2500.5")).toBe("17500.5");
  });

  it("groups paidTotals strictly by paid currency without converting or mixing currencies", () => {
    const items: PlanItemDTO[] = [
      itemDto(
        makeItemRow({ id: "a", paid_amount: "0.10", paid_currency: "USD", paid_date: "2026-09-01" }),
        "Asia/Tokyo",
        "2026-09-26",
      ),
      itemDto(
        makeItemRow({ id: "b", paid_amount: "0.20", paid_currency: "USD", paid_date: "2026-09-02" }),
        "Asia/Tokyo",
        "2026-09-26",
      ),
      itemDto(
        makeItemRow({ id: "c", paid_amount: "12000.00", paid_currency: "JPY", paid_date: "2026-09-03" }),
        "Asia/Tokyo",
        "2026-09-26",
      ),
      itemDto(makeItemRow({ id: "d", paid_amount: null }), "Asia/Tokyo", "2026-09-26"),
    ];
    expect(paidTotalsOf(items)).toEqual([
      { currency: "JPY", total: "12000", paidCount: 1 },
      { currency: "USD", total: "0.3", paidCount: 2 },
    ]);
  });
});

describe("Milestone 3 shared Zod schemas (NUL rejection, bounds, URL validation)", () => {
  it("validates checklist single/batch schemas and rejects NUL bytes and oversize batches", () => {
    expect(checklistCreateSchema.safeParse({ label: "Passport", category: "documents" }).success).toBe(true);
    expect(
      checklistCreateSchema.safeParse({
        items: [
          { label: "Power adapter", category: "tech", note: "Type A" },
          { label: "Rain jacket", category: "clothing" },
        ],
      }).success,
    ).toBe(true);
    expect(checklistCreateSchema.safeParse({ label: "Bad\u0000label" }).success).toBe(false);
    expect(checklistCreateSchema.safeParse({ label: "OK", note: "Bad\u0000note" }).success).toBe(false);
    expect(
      checklistCreateSchema.safeParse({
        items: Array.from({ length: 41 }, (_, i) => ({ label: `Item ${i}` })),
      }).success,
    ).toBe(false);
    expect(checklistPatchSchema.safeParse({}).success).toBe(false);
    expect(checklistPatchSchema.safeParse({ packed: true }).success).toBe(true);
    const patched = checklistPatchSchema.parse({ packed: true });
    expect(patched.note).toBeUndefined();
  });

  it("validates idea schemas (non-flight only, same URL validator as plan_items, NUL check)", () => {
    expect(
      ideaCreateSchema.safeParse({
        type: "meal",
        title: "Ichiran Ramen",
        location: "Shibuya",
        notes: "Late night",
        links: [{ label: "Site", url: "https://ichiran.com" }],
        estimatedPrice: { amount: "15.50", currency: "USD" },
      }).success,
    ).toBe(true);
    expect(ideaCreateSchema.safeParse({ type: "flight", title: "Bad flight idea" }).success).toBe(false);
    expect(
      ideaCreateSchema.safeParse({
        type: "activity",
        title: "Bad link",
        links: [{ label: "JS", url: "javascript:alert(1)" }],
      }).success,
    ).toBe(false);
    expect(ideaCreateSchema.safeParse({ type: "activity", title: "Bad\u0000title" }).success).toBe(false);
    expect(ideaPatchSchema.safeParse({}).success).toBe(false);
    expect(ideaPromoteSchema.safeParse({ localTime: "09:00" }).success).toBe(false);
    expect(ideaPromoteSchema.safeParse({ localDate: "2026-11-16", localTime: "09:00" }).success).toBe(true);
  });

  it("validates paidPrice, confirmationRef, and account preferences", () => {
    expect(paidPriceSchema.safeParse({ amount: "120.50", currency: "USD", paidDate: "2026-09-20" }).success).toBe(true);
    expect(paidPriceSchema.safeParse({ amount: "120.555", currency: "USD", paidDate: "2026-09-20" }).success).toBe(
      false,
    );
    expect(paidPriceSchema.safeParse({ amount: "120", currency: "USD", paidDate: "2026-02-30" }).success).toBe(false);

    const validItem = itemInputSchema.safeParse({
      type: "lodging",
      title: "Hotel",
      location: null,
      notes: null,
      links: [],
      mapUrl: null,
      bookingStatus: "booked",
      bookingDueDate: null,
      plannedPrice: null,
      paidPrice: { amount: "420.00", currency: "USD", paidDate: "2026-09-15" },
      confirmationRef: "  CONF-12345  ",
      localDate: "2026-11-15",
      localTime: null,
      timeZone: null,
      timeDisambiguation: null,
      durationMinutes: null,
    });
    expect(validItem.success).toBe(true);
    if (validItem.success) {
      expect(validItem.data.confirmationRef).toBe("CONF-12345");
    }

    const tooLongRef = itemInputSchema.safeParse({
      type: "lodging",
      title: "Hotel",
      location: null,
      notes: null,
      links: [],
      mapUrl: null,
      bookingStatus: "booked",
      bookingDueDate: null,
      plannedPrice: null,
      confirmationRef: "A".repeat(81),
      localDate: "2026-11-15",
      localTime: null,
      timeZone: null,
      timeDisambiguation: null,
      durationMinutes: null,
    });
    expect(tooLongRef.success).toBe(false);

    const nulRef = itemInputSchema.safeParse({
      type: "lodging",
      title: "Hotel",
      location: null,
      notes: null,
      links: [],
      mapUrl: null,
      bookingStatus: "booked",
      bookingDueDate: null,
      plannedPrice: null,
      confirmationRef: "ABC\u0000123",
      localDate: "2026-11-15",
      localTime: null,
      timeZone: null,
      timeDisambiguation: null,
      durationMinutes: null,
    });
    expect(nulRef.success).toBe(false);

    expect(
      accountPreferencesPatchSchema.safeParse({ bookingRemindersEnabled: true, reminderLeadDays: 7 }).success,
    ).toBe(true);
    expect(accountPreferencesPatchSchema.safeParse({ reminderLeadDays: 5 }).success).toBe(false);
    expect(accountPreferencesPatchSchema.safeParse({}).success).toBe(false);
  });
});

describe("GMAIL-6 PDF attachment metadata & server-built Gmail deep link", () => {
  it("extracts up to 10 scrubbed PDF filenames from MIME metadata without reading attachment bytes", () => {
    const payload = {
      mimeType: "multipart/mixed",
      parts: [
        { mimeType: "text/plain", body: { data: "SGVsbG8=" } },
        {
          mimeType: "application/pdf",
          filename: "ANA_eTicket_NH7_Passport:AB123456.pdf\u0000\n",
          body: { attachmentId: "att-1", size: 84210 },
        },
        {
          mimeType: "application/octet-stream",
          filename: "Hotel_Receipt_4111-1111-1111-1111.PDF",
          body: { attachmentId: "att-2", size: 12000 },
        },
        {
          mimeType: "image/png",
          filename: "logo.png",
          body: { attachmentId: "att-3", size: 500 },
        },
        {
          mimeType: "application/pdf",
          headers: [{ name: "Content-Disposition", value: 'attachment; filename="BoardingPass.pdf"' }],
          body: { attachmentId: "att-4" },
        },
        // Duplicate filename (case-insensitive) should be deduplicated
        {
          mimeType: "application/pdf",
          filename: "boardingpass.pdf",
          body: { attachmentId: "att-5", size: 999 },
        },
      ],
    };

    const pdfs = extractPdfAttachments(payload);
    expect(pdfs).toHaveLength(3);
    expect(pdfs[0]).toEqual({ filename: "ANA_eTicket_NH7_passport: [redacted].pdf", size: 84210 });
    expect(pdfs[1]).toEqual({ filename: "Hotel_Receipt_[redacted card].PDF", size: 12000 });
    expect(pdfs[2]).toEqual({ filename: "BoardingPass.pdf" });
  });

  it("clamps long PDF filenames to 120 chars and caps list at 10 attachments", () => {
    const parts = Array.from({ length: 14 }, (_, i) => ({
      mimeType: "application/pdf",
      filename: `${"x".repeat(130)}_${i}.pdf`,
      body: { attachmentId: `att-${i}`, size: i * 100 },
    }));
    const pdfs = extractPdfAttachments({ mimeType: "multipart/mixed", parts });
    expect(pdfs).toHaveLength(1); // all truncated to identical 120 'x's -> deduplicated
    expect(pdfs[0]!.filename.length).toBeLessThanOrEqual(120);

    const distinct = Array.from({ length: 14 }, (_, i) => ({
      mimeType: "application/pdf",
      filename: `ticket_${i}.pdf`,
      body: { attachmentId: `att-${i}`, size: 100 },
    }));
    expect(extractPdfAttachments({ mimeType: "multipart/mixed", parts: distinct })).toHaveLength(10);
  });

  it("builds PII-free Gmail deep link with PDF-aware label and rejects invalid messageId", () => {
    expect(
      buildGmailDeepLink({
        messageId: "18f0a2b3c4d5e6f7",
        subject: "Hotel booking",
        sender: "hotel@example.com",
        date: "2026-09-01",
      }),
    ).toEqual({
      label: "Confirmation email (Gmail)",
      url: "https://mail.google.com/mail/#all/18f0a2b3c4d5e6f7",
    });

    expect(
      buildGmailDeepLink({
        messageId: "18f0a2b3c4d5e6f7",
        subject: "Flight receipt",
        sender: "ana@example.com",
        date: "2026-09-01",
        pdfFilenames: ["eTicket.pdf"],
      }),
    ).toEqual({
      label: "Confirmation email & PDF (Gmail)",
      url: "https://mail.google.com/mail/#all/18f0a2b3c4d5e6f7",
    });

    expect(
      buildGmailDeepLink({
        messageId: "bad/id?email=user@example.com",
        subject: "Bad",
        sender: "bad@example.com",
        date: "2026-09-01",
      }),
    ).toBeNull();
  });
});

describe("AI tool validation (GMAIL-6, PREP-3, IDEA-2, paidPrice forbidden)", () => {
  const row = makeItemRow();
  const dto = itemDto(row, BASE_TRIP.time_zone, "2026-09-26");
  const itemsById = new Map([[row.id, { dto, row }]]);
  const ideaRow = makeIdeaRow();
  const ideaDtoObj = ideaDto(ideaRow);
  const ideasById = new Map([[ideaRow.id, { dto: ideaDtoObj, row: ideaRow }]]);

  it("strictly forbids paidPrice in apply_small_change, propose_changes, and draft initialItems", () => {
    const smallAdd = validateSmallChangeArgs(
      {
        action: "add_item",
        summary: "Add dinner",
        item: {
          type: "meal",
          title: "Dinner",
          paidPrice: { amount: "50", currency: "USD", paidDate: "2026-09-20" },
        },
      },
      { trip: BASE_TRIP, itemsById, liveItemCount: 1 },
    );
    expect(smallAdd.ok).toBe(false);

    const smallUpdate = validateSmallChangeArgs(
      {
        action: "update_item",
        summary: "Mark paid",
        itemId: row.id,
        patch: { paidPrice: { amount: "420", currency: "USD", paidDate: "2026-09-20" } },
      },
      { trip: BASE_TRIP, itemsById, liveItemCount: 1 },
    );
    expect(smallUpdate.ok).toBe(false);

    const propAdd = validateTripProposalArgs(
      {
        summary: "Add paid item",
        ops: [
          {
            kind: "add_item",
            item: {
              type: "meal",
              title: "Dinner",
              paidPrice: { amount: "50", currency: "USD", paidDate: "2026-09-20" },
            },
          },
        ],
      },
      { trip: BASE_TRIP, role: "owner", itemsById, liveItemCount: 1 },
    );
    expect(propAdd.ok).toBe(false);

    const draftTrip = createTripSchema.safeParse({
      title: "Kyoto",
      destination: "Kyoto, Japan",
      startDate: "2026-11-15",
      endDate: "2026-11-20",
      timeZone: "Asia/Tokyo",
      budget: null,
      initialItems: [
        {
          type: "meal",
          title: "Dinner",
          paidPrice: { amount: "50", currency: "USD", paidDate: "2026-09-20" },
        },
      ],
    });
    expect(draftTrip.success).toBe(false);
  });

  it("gates confirmationRef strictly on verified emailEvidence and auto-attaches server-built Gmail deep link", () => {
    // Non-email proposal cannot set confirmationRef
    const nonEmail = validateTripProposalArgs(
      {
        summary: "Add hotel",
        ops: [
          {
            kind: "add_item",
            confirmationRef: "H12345",
            item: { type: "lodging", title: "Hotel", localDate: "2026-11-15" },
          },
        ],
      },
      { trip: BASE_TRIP, role: "owner", itemsById, liveItemCount: 1 },
    );
    expect(nonEmail.ok).toBe(false);

    // apply_small_change cannot set confirmationRef
    const smallRef = validateSmallChangeArgs(
      {
        action: "update_item",
        summary: "Set confirmation ref",
        itemId: row.id,
        patch: { confirmationRef: "H12345" },
      },
      { trip: BASE_TRIP, itemsById, liveItemCount: 1 },
    );
    expect(smallRef.ok).toBe(false);

    // Verified emailEvidence with PDF attaches deep link + confirmationRef on both add_item and update_item
    const evidence: EmailEvidence = {
      messageId: "msg_pdf_okura",
      subject: "Hotel Okura Confirmation",
      sender: "reservations@okura.jp",
      date: "2026-09-10",
      pdfFilenames: ["Okura_Voucher.pdf"],
    };
    const readEmails = new Map([[evidence.messageId, evidence]]);
    const verified = validateTripProposalArgs(
      {
        summary: "Import hotel confirmation",
        ops: [
          {
            kind: "add_item",
            emailMessageId: "msg_pdf_okura",
            verifiedBookingStatus: "booked",
            verifiedPriceLabel: "quote",
            confirmationRef: "  OKURA-8899  ",
            item: {
              type: "lodging",
              title: "Hotel Okura Annex",
              localDate: "2026-11-16",
              plannedPrice: { amount: "380", currency: "USD" },
              notes: "Includes voucher PDF Okura_Voucher.pdf in Gmail.",
            },
          },
          {
            kind: "update_item",
            itemId: row.id,
            emailMessageId: "msg_pdf_okura",
            verifiedBookingStatus: "booked",
            confirmationRef: "OKURA-7766",
            patch: {},
          },
        ],
      },
      { trip: BASE_TRIP, role: "owner", itemsById, liveItemCount: 1, readEmails },
    );
    expect(verified.ok).toBe(true);
    if (verified.ok) {
      const addOp = verified.data.ops[0]!;
      expect(addOp.kind).toBe("add_item");
      if (addOp.kind === "add_item") {
        expect(addOp.emailEvidence).toEqual(evidence);
        expect(addOp.emailVerifiedBooking).toEqual({
          bookingStatus: "booked",
          priceLabel: "quote",
          confirmationRef: "OKURA-8899",
        });
        expect(addOp.item.links).toEqual([
          { label: "Confirmation email & PDF (Gmail)", url: "https://mail.google.com/mail/#all/msg_pdf_okura" },
        ]);
      }
      const updOp = verified.data.ops[1]!;
      expect(updOp.kind).toBe("update_item");
      if (updOp.kind === "update_item") {
        expect(updOp.emailVerifiedBooking).toEqual({ bookingStatus: "booked", confirmationRef: "OKURA-7766" });
        expect(updOp.patch.links).toEqual([
          { label: "Confirmation email & PDF (Gmail)", url: "https://mail.google.com/mail/#all/msg_pdf_okura" },
        ]);
        expect(updOp.changes.some((c) => c.field === "Confirmation #" && c.after === "OKURA-7766")).toBe(true);
      }
    }

    // Spoofing uploaded-booking without uploadEvidence on the turn is rejected
    const spoofedUpload = validateTripProposalArgs(
      {
        summary: "Spoof upload",
        ops: [
          {
            kind: "add_item",
            sourceMessageId: "uploaded-booking",
            verifiedBookingStatus: "booked",
            item: { type: "lodging", title: "Hotel", localDate: "2026-11-15" },
          },
        ],
      },
      { trip: BASE_TRIP, role: "owner", itemsById, liveItemCount: 1 },
    );
    expect(spoofedUpload.ok).toBe(false);

    // Valid uploadEvidence attaches uploadEvidence + emailVerifiedBooking without any Gmail deep link
    const uploadEvidence = { kind: "pdf" as const, label: "Okura_Voucher.pdf" };
    const verifiedUpload = validateTripProposalArgs(
      {
        summary: "Import uploaded voucher",
        ops: [
          {
            kind: "add_item",
            sourceMessageId: "uploaded-booking",
            verifiedBookingStatus: "booked",
            verifiedPriceLabel: "quote",
            confirmationRef: "UP-123",
            item: {
              type: "lodging",
              title: "Hotel Okura",
              localDate: "2026-11-16",
              plannedPrice: { amount: "380", currency: "USD" },
            },
          },
        ],
      },
      { trip: BASE_TRIP, role: "owner", itemsById, liveItemCount: 1, uploadEvidence },
    );
    expect(verifiedUpload.ok).toBe(true);
    if (verifiedUpload.ok) {
      const addOp = verifiedUpload.data.ops[0]!;
      expect(addOp.kind).toBe("add_item");
      if (addOp.kind === "add_item") {
        expect(addOp.uploadEvidence).toEqual(uploadEvidence);
        expect(addOp.emailEvidence).toBeUndefined();
        expect(addOp.item.links).toEqual([]);
        expect(addOp.emailVerifiedBooking).toEqual({
          bookingStatus: "booked",
          priceLabel: "quote",
          confirmationRef: "UP-123",
        });
      }
    }

    // Draft mode rejects confirmationRef flag (drafts stay unbooked suggestions)
    const draftWithRef = validateDraftProposalArgs(
      {
        summary: "Draft with ref",
        ops: [
          {
            kind: "add_item",
            emailMessageId: "msg_pdf_okura",
            confirmationRef: "OKURA-8899",
            item: { type: "lodging", title: "Hotel Okura", localDate: "2026-11-16" },
          },
        ],
      },
      { draftTrip: { timeZone: "Asia/Tokyo" }, draftItemCount: 0, readEmails },
    );
    expect(draftWithRef.ok).toBe(false);
  });

  it("accepts the other item variant's fields when the model sends them empty, and still rejects real values", () => {
    const emptyFlightEndpoint = { airportCode: null, localDateTime: null, timeZone: null };
    // The exact shape gpt-6.2-sol sent live for "add lunch at Paia Fish Market".
    const lunch = {
      type: "meal",
      title: "Lunch at Paia Fish Market",
      bookingStatus: "not_required",
      location: "Paia Fish Market, Paia, Maui",
      notes: null,
      links: [],
      plannedPrice: null,
      localDate: "2026-11-16",
      localTime: "14:15",
      timeZone: null,
      durationMinutes: 45,
      plannedDepartureDate: null,
      airline: null,
      flightNumber: null,
      departure: emptyFlightEndpoint,
      arrival: emptyFlightEndpoint,
    };
    const add = validateSmallChangeArgs(
      { action: "add_item", summary: "Add lunch", item: lunch },
      { trip: BASE_TRIP, itemsById, liveItemCount: 1 },
    );
    expect(add.ok).toBe(true);
    if (add.ok && add.data.action === "add_item") {
      expect(add.data.item).not.toHaveProperty("airline");
      expect(add.data.item).not.toHaveProperty("departure");
    }

    const proposed = validateTripProposalArgs(
      { summary: "Add lunch", ops: [{ kind: "add_item", item: lunch }] },
      { trip: BASE_TRIP, role: "owner", itemsById, liveItemCount: 1, ideasById, ideasCount: 1 },
    );
    expect(proposed.ok).toBe(true);

    const flight = {
      type: "flight",
      title: "Tokyo to Osaka",
      bookingStatus: "needs_booking",
      plannedDepartureDate: "2026-11-17",
      airline: "ANA",
      flightNumber: null,
      departure: { airportCode: "HND", localDateTime: null, timeZone: null },
      arrival: { airportCode: "ITM", localDateTime: null, timeZone: null },
      localDate: null,
      localTime: null,
      timeZone: null,
      durationMinutes: null,
    };
    const flightAdd = validateSmallChangeArgs(
      { action: "add_item", summary: "Add flight", item: flight },
      { trip: BASE_TRIP, itemsById, liveItemCount: 1 },
    );
    expect(flightAdd.ok).toBe(true);

    // A real value in the other variant's fields is contradictory data, not filler: still rejected.
    const contradictory = validateSmallChangeArgs(
      { action: "add_item", summary: "Add lunch", item: { ...lunch, airline: "Hawaiian" } },
      { trip: BASE_TRIP, itemsById, liveItemCount: 1 },
    );
    expect(contradictory.ok).toBe(false);

    // A patch on a non-flight item with an all-empty flightDetails block is accepted.
    const patched = validateSmallChangeArgs(
      {
        action: "update_item",
        summary: "Rename hotel",
        itemId: row.id,
        patch: {
          title: "Hotel Okura",
          flightDetails: {
            plannedDepartureDate: null,
            airline: null,
            flightNumber: null,
            departure: emptyFlightEndpoint,
            arrival: emptyFlightEndpoint,
          },
        },
      },
      { trip: BASE_TRIP, itemsById, liveItemCount: 1 },
    );
    expect(patched.ok).toBe(true);
    const patchedWithRealFlight = validateSmallChangeArgs(
      {
        action: "update_item",
        summary: "Rename hotel",
        itemId: row.id,
        patch: { title: "Hotel Okura", flightDetails: { airline: "ANA" } },
      },
      { trip: BASE_TRIP, itemsById, liveItemCount: 1 },
    );
    expect(patchedWithRealFlight.ok).toBe(false);
  });

  it("reads null type, title and booking status in a patch as unchanged, and lets verified Booked win", () => {
    const booked = makeItemRow({ booking_status: "booked", booking_due_date: null });
    const bookedDto = itemDto(booked, BASE_TRIP.time_zone, "2026-09-26");
    const bookedById = new Map([[booked.id, { dto: bookedDto, row: booked }]]);

    const keep = validateSmallChangeArgs(
      {
        action: "update_item",
        summary: "Update notes",
        itemId: booked.id,
        patch: { title: null, type: null, bookingStatus: null, notes: "Late check-in" },
      },
      { trip: BASE_TRIP, itemsById: bookedById, liveItemCount: 1 },
    );
    expect(keep.ok).toBe(true);
    if (keep.ok && keep.data.action === "update_item") {
      expect(keep.data.patch).not.toHaveProperty("type");
      expect(keep.data.patch).not.toHaveProperty("bookingStatus");
      expect(keep.data.patch).not.toHaveProperty("title");
    }

    // A real downgrade of a person's Booked is still refused.
    const downgrade = validateSmallChangeArgs(
      { action: "update_item", summary: "Unbook", itemId: booked.id, patch: { bookingStatus: "Needs booking" } },
      { trip: BASE_TRIP, itemsById: bookedById, liveItemCount: 1 },
    );
    expect(downgrade.ok).toBe(false);

    // With a verified Booked from a read email, a contradictory status in the same patch is ignored.
    const evidence: EmailEvidence = {
      messageId: "msg_okura_booked",
      subject: "Hotel Okura Confirmation",
      sender: "reservations@okura.jp",
      date: "2026-09-10",
      pdfFilenames: [],
    };
    const verified = validateTripProposalArgs(
      {
        summary: "Sync hotel",
        ops: [
          {
            kind: "update_item",
            itemId: booked.id,
            emailMessageId: evidence.messageId,
            verifiedBookingStatus: "booked",
            patch: { type: null, bookingStatus: "Needs booking", notes: "Confirmed by email" },
          },
        ],
      },
      {
        trip: BASE_TRIP,
        role: "owner",
        itemsById: bookedById,
        liveItemCount: 1,
        readEmails: new Map([[evidence.messageId, evidence]]),
      },
    );
    expect(verified.ok).toBe(true);
  });

  it("validates add_checklist_items, add_ideas, and promote_idea (never booked) and includes checklist/ideas in context", () => {
    const validPrep = validateTripProposalArgs(
      {
        summary: "Add prep items and promote food walk",
        ops: [
          {
            kind: "add_checklist_items",
            items: [
              { category: "documents", label: "Passport", note: "Valid 6+ months" },
              { category: "tech", label: "eSIM" },
            ],
          },
          {
            kind: "add_ideas",
            items: [
              {
                type: "activity",
                title: "Philosopher's Path",
                location: "Higashiyama, Kyoto",
                estimatedPrice: { amount: "0", currency: "JPY" },
              },
            ],
          },
          {
            kind: "promote_idea",
            ideaId: ideaRow.id,
            localDate: "2026-11-16",
            localTime: "12:00",
            durationMinutes: 90,
            bookingStatus: "not_required",
          },
        ],
      },
      { trip: BASE_TRIP, role: "editor", itemsById, liveItemCount: 1, ideasById, ideasCount: 1 },
    );
    expect(validPrep.ok).toBe(true);
    if (validPrep.ok) {
      expect(validPrep.data.ops.map((o) => o.kind)).toEqual(["add_checklist_items", "add_ideas", "promote_idea"]);
      const promoteOp = validPrep.data.ops[2]!;
      if (promoteOp.kind === "promote_idea") {
        expect(promoteOp.ideaTitle).toBe("Nishiki Market food walk");
      }
    }

    // The shared `items` schema invites models to fill the sibling kind's fields (seen live with
    // gpt-6.2-sol): keep each kind's own keys instead of rejecting the whole proposal.
    const crossFilled = validateTripProposalArgs(
      {
        summary: "Packing list and ideas with sibling fields filled in",
        ops: [
          {
            kind: "add_checklist_items",
            items: [
              {
                category: "health",
                label: "Reef-safe sunscreen",
                note: null,
                type: "other",
                title: "Reef-safe sunscreen",
                location: null,
                notes: null,
                estimatedPrice: null,
              },
            ],
          },
          {
            kind: "add_ideas",
            items: [
              {
                category: "other",
                label: "Shave ice",
                note: null,
                type: "meal",
                title: "Ululani's Shave Ice",
                location: "Lahaina",
                notes: null,
                estimatedPrice: null,
              },
            ],
          },
        ],
      },
      { trip: BASE_TRIP, role: "editor", itemsById, liveItemCount: 1, ideasById, ideasCount: 1 },
    );
    expect(crossFilled.ok).toBe(true);
    if (crossFilled.ok) {
      const [checklistOp, ideasOp] = crossFilled.data.ops;
      if (checklistOp?.kind !== "add_checklist_items" || ideasOp?.kind !== "add_ideas") throw new Error("op kinds");
      expect(Object.keys(checklistOp.items[0]!).sort()).toEqual(["category", "label", "note"]);
      expect(checklistOp.items[0]!.label).toBe("Reef-safe sunscreen");
      expect(Object.keys(ideasOp.items[0]!).sort()).toEqual(["estimatedPrice", "location", "notes", "title", "type"]);
      expect(ideasOp.items[0]!.title).toBe("Ululani's Shave Ice");
    }

    // promote_idea rejects booked
    const bookedPromote = validateTripProposalArgs(
      {
        summary: "Promote booked",
        ops: [{ kind: "promote_idea", ideaId: ideaRow.id, bookingStatus: "booked" }],
      },
      { trip: BASE_TRIP, role: "owner", itemsById, liveItemCount: 1, ideasById, ideasCount: 1 },
    );
    expect(bookedPromote.ok).toBe(false);

    // promote_idea rejects unknown ideaId
    const unknownPromote = validateTripProposalArgs(
      {
        summary: "Promote missing",
        ops: [{ kind: "promote_idea", ideaId: "99999999-9999-4999-8999-999999999999" }],
      },
      { trip: BASE_TRIP, role: "owner", itemsById, liveItemCount: 1, ideasById, ideasCount: 1 },
    );
    expect(unknownPromote.ok).toBe(false);

    // Context caps checklist at 100 and ideas at 60
    const manyChecklist: ChecklistItemDTO[] = Array.from({ length: 120 }, (_, i) => ({
      id: `c-${i}`,
      category: "other",
      label: `Checklist ${i}`,
      note: null,
      packed: false,
      source: "manual",
      sortOrder: i,
      createdAt: "2026-09-01T00:00:00.000Z",
      updatedAt: "2026-09-01T00:00:00.000Z",
    }));
    const manyIdeas: TripIdeaDTO[] = Array.from({ length: 75 }, (_, i) => ({
      id: `i-${i}`,
      type: "activity",
      title: `Idea ${i}`,
      location: null,
      notes: null,
      links: [],
      estimatedPrice: null,
      source: "manual",
      starCount: 0,
      starredByMe: false,
      createdAt: "2026-09-01T00:00:00.000Z",
      updatedAt: "2026-09-01T00:00:00.000Z",
    }));
    const ctxText = buildTripContext({
      trip: BASE_TRIP,
      role: "owner",
      items: [dto],
      checklist: manyChecklist,
      ideas: manyIdeas,
      pendingProposals: [],
      today: "2026-09-26",
      nowMs: 0,
    });
    const jsonLine = ctxText.split("Current live trip snapshot (JSON):\n")[1]!;
    const snapshot = JSON.parse(jsonLine) as { checklist: unknown[]; ideas: unknown[] };
    expect(snapshot.checklist).toHaveLength(100);
    expect(snapshot.ideas).toHaveLength(60);
  });
});

describe("booking reminder classification & email formatter (BOOK-5, BOOK-6)", () => {
  it("classifies overdue, due_today, upcoming within lead days, and skips outside window", () => {
    expect(classifyBookingReminder("2026-10-01", "2026-10-02", 3)).toEqual({ kind: "overdue", daysUntilDue: -1 });
    expect(classifyBookingReminder("2026-10-01", "2026-10-01", 3)).toEqual({ kind: "due_today", daysUntilDue: 0 });
    expect(classifyBookingReminder("2026-10-04", "2026-10-01", 3)).toEqual({ kind: "upcoming", daysUntilDue: 3 });
    expect(classifyBookingReminder("2026-10-05", "2026-10-01", 3)).toBeNull();
    expect(classifyBookingReminder("2026-10-08", "2026-10-01", 7)).toEqual({ kind: "upcoming", daysUntilDue: 7 });
    expect(classifyBookingReminder("2026-10-02", "2026-10-01", 1)).toEqual({ kind: "upcoming", daysUntilDue: 1 });
    expect(classifyBookingReminder("2026-10-03", "2026-10-01", 1)).toBeNull();
  });

  it("escapes HTML, strips header control chars, and includes only safe reminder fields", () => {
    const mail = bookingReminderEmail([
      {
        tripId: "11111111-1111-4111-8111-111111111111",
        tripTitle: "Kyoto <script>alert(1)</script>\r\nBcc: evil@example.com",
        itemTitle: "Book Ryokan & Onsen",
        dueDate: "2026-10-01",
        kind: "overdue",
        daysUntilDue: -2,
        url: "http://localhost:3000/trips/11111111-1111-4111-8111-111111111111?view=bookings",
      },
      {
        tripId: "11111111-1111-4111-8111-111111111111",
        tripTitle: "Kyoto <script>alert(1)</script>\r\nBcc: evil@example.com",
        itemTitle: "Shinkansen tickets",
        dueDate: "2026-10-04",
        kind: "upcoming",
        daysUntilDue: 3,
        url: "http://localhost:3000/trips/11111111-1111-4111-8111-111111111111?view=bookings",
      },
    ]);
    expect(mail.subject).not.toMatch(/[\r\n]/);
    expect(mail.subject).toContain("2 booking reminders (1 overdue)");
    expect(mail.html).not.toContain("<script>");
    expect(mail.html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(mail.html).toContain("Book Ryokan &amp; Onsen");
    expect(mail.text).toContain("Overdue (book by 2026-10-01)");
    expect(mail.text).toContain("Due in 3 days (book by 2026-10-04)");
    expect(mail.text).toContain("/trips/11111111-1111-4111-8111-111111111111?view=bookings");
  });
});

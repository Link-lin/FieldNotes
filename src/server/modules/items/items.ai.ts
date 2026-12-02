import "server-only";
import { aiItemPatchSchema, type AiItemPatchDTO, type EmailVerifiedBooking } from "@/shared/ai-chat";
import { flightReadyToBook } from "@/shared/booking";
import type { FieldError, PlanItemDTO } from "@/shared/dto";
import { itemInputOf } from "@/shared/fields";
import { trimAmount } from "@/shared/money";
import type { ItemInput } from "@/shared/schemas";

export { aiItemPatchSchema, itemInputOf };
export type AiItemPatch = AiItemPatchDTO;

/*
 * What the in-app AI planner may change on an existing item (CHAT-5), as pure rules: the shape of its
 * patch (shared via src/shared/ai-chat.ts), and how the patch merges onto the stored item. The merged
 * item then goes through the same schema and schedule checks as an edit in the app, so this file only
 * adds what is specific to an AI: no `Booked`, no quote, no book-by date, no map link, and a place
 * change drops the map pin.
 */

const blank = (v: string | null | undefined): string | null =>
  v === undefined || v === null || v.trim() === "" ? null : v.trim();

export type AiPatchResult = { input: ItemInput; clearedPin: boolean } | { errors: FieldError[] };

/**
 * Merges an AI chat's patch onto the stored item, or says why it cannot. The caller validates the merged item.
 * `emailVerified` is supplied ONLY when the server has verified `emailEvidence` on the proposal (GMAIL-4).
 */
export function applyAiPatch(
  current: PlanItemDTO,
  patch: AiItemPatch,
  emailVerified?: EmailVerifiedBooking | null,
): AiPatchResult {
  const errors: FieldError[] = [];
  const refuse = (path: string, message: string) => errors.push({ path, code: "invalid", message });
  const input = structuredClone(itemInputOf(current)) as Record<string, unknown> & ItemInput;
  const flight = current.type === "flight";
  const hasVerifiedChange = Boolean(
    emailVerified &&
    (emailVerified.bookingStatus !== undefined ||
      emailVerified.priceLabel !== undefined ||
      emailVerified.confirmationRef !== undefined),
  );

  if (Object.keys(patch).length === 0 && !hasVerifiedChange) {
    refuse("", "Nothing to change: send at least one field.");
  }

  if (patch.type !== undefined && patch.type !== current.type) {
    if (flight) refuse("type", "A flight can't become another type. Delete it and add the right one.");
    else input.type = patch.type;
  }
  if (patch.title !== undefined) input.title = patch.title;
  if (patch.location !== undefined) input.location = patch.location;
  if (patch.notes !== undefined) input.notes = patch.notes;
  if (patch.links !== undefined) input.links = patch.links;

  if (flight) {
    for (const key of ["localDate", "localTime", "timeZone", "durationMinutes"] as const) {
      if (patch[key] !== undefined)
        refuse(key, "A flight uses flightDetails (airports and local times) instead of this field.");
    }
    const details = patch.flightDetails;
    if (details && input.type === "flight") {
      if (details.plannedDepartureDate !== undefined) input.plannedDepartureDate = details.plannedDepartureDate;
      if (details.airline !== undefined) input.airline = details.airline;
      if (details.flightNumber !== undefined) input.flightNumber = details.flightNumber;
      for (const side of ["departure", "arrival"] as const) {
        const change = details[side];
        if (!change) continue;
        const end = input[side];
        if (change.airportCode !== undefined) end.airportCode = change.airportCode;
        if (change.timeZone !== undefined) end.timeZone = change.timeZone;
        if (change.localDateTime !== undefined) {
          end.localDateTime = change.localDateTime;
          end.timeDisambiguation = null;
        }
      }
    }
  } else {
    if (patch.flightDetails !== undefined) refuse("flightDetails", "Only a flight has flightDetails.");
    if (input.type !== "flight") {
      const when = input as Extract<ItemInput, { localDate: unknown }>;
      let rescheduled = false;
      if (patch.localDate !== undefined) {
        when.localDate = patch.localDate;
        rescheduled = true;
      }
      if (patch.localTime !== undefined) {
        when.localTime = patch.localTime;
        rescheduled = true;
      }
      if (patch.timeZone !== undefined) {
        when.timeZone = patch.timeZone;
        rescheduled = true;
      }
      if (patch.durationMinutes !== undefined) when.durationMinutes = patch.durationMinutes;
      // An earlier/later choice belonged to the old time.
      if (rescheduled) when.timeDisambiguation = null;
    }
  }

  // A saved map pin belongs to the old place; an AI cannot supply a link or coordinates (MAP-2), so the pin goes.
  let clearedPin = false;
  if (patch.location !== undefined && blank(patch.location) !== current.location && current.mapUrl) {
    input.mapUrl = null;
    clearedPin = true;
  }

  // Booking: an AI can say an item needs booking or not, never undo a person's Booked.
  // Only server-verified email evidence (GMAIL-4) may mark an item Booked (enforcing FLIGHT-2 for flights).
  if (patch.bookingStatus !== undefined) {
    if (current.bookingStatus === "booked")
      refuse("bookingStatus", "This item is marked Booked, which only a person can change in Field Notes.");
    else {
      input.bookingStatus = patch.bookingStatus === "Needs booking" ? "needs_booking" : "not_required";
      if (input.bookingStatus !== "needs_booking") input.bookingDueDate = null;
    }
  }
  if (emailVerified?.bookingStatus === "booked") {
    if (input.type === "flight" && !flightReadyToBook(input)) {
      refuse(
        "bookingStatus",
        "Add departure and arrival airports, local times, and time zones before marking a flight Booked.",
      );
    } else {
      input.bookingStatus = "booked";
      input.bookingDueDate = null;
    }
  }

  if (patch.plannedPrice !== undefined) {
    if (patch.plannedPrice === null) input.plannedPrice = null;
    else {
      const old = current.plannedPrice;
      const same =
        old &&
        old.currency === patch.plannedPrice.currency &&
        trimAmount(old.amount) === trimAmount(patch.plannedPrice.amount);
      // Saying the same price again keeps whatever it already was (a person's quote stays a quote).
      input.plannedPrice = {
        amount: patch.plannedPrice.amount,
        currency: patch.plannedPrice.currency,
        label: same ? old.label : "estimate",
      };
    }
  }

  if (emailVerified?.priceLabel !== undefined) {
    if (!input.plannedPrice) {
      if (emailVerified.priceLabel === "quote") {
        refuse("plannedPrice", "A confirmed quote requires a planned price.");
      }
    } else {
      input.plannedPrice = {
        ...input.plannedPrice,
        label: emailVerified.priceLabel,
      };
    }
  }

  if (emailVerified?.confirmationRef !== undefined) {
    input.confirmationRef = emailVerified.confirmationRef;
  }

  return errors.length ? { errors } : { input: input as ItemInput, clearedPin };
}

/** Whether the merged price differs from the stored one: a new or changed price is an AI estimate (BUDGET-4). */
export function priceChanged(before: PlanItemDTO["plannedPrice"], after: ItemInput["plannedPrice"]): boolean {
  if (!after) return false;
  if (!before) return true;
  return (
    before.currency !== after.currency ||
    trimAmount(before.amount) !== trimAmount(after.amount) ||
    before.label !== after.label
  );
}

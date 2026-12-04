import "server-only";
import { aiItemPatchSchema, type AiItemPatchDTO, type EmailVerifiedBooking } from "@/shared/ai-chat";
import { flightReadyToBook } from "@/shared/booking";
import type { FieldError, PlanItemDTO } from "@/shared/dto";
import { itemInputOf } from "@/shared/fields";
import { trimAmount } from "@/shared/money";
import type { ItemInput } from "@/shared/schemas";

export { aiItemPatchSchema, itemInputOf };
export type AiItemPatch = AiItemPatchDTO;
export type AiPatchResult = { input: ItemInput; clearedPin: boolean } | { errors: FieldError[] };

const blank = (v: string | null | undefined) => (v == null || v.trim() === "" ? null : v.trim());

/** Merges an AI chat patch onto the stored item; `emailVerified` is supplied only when verified by server evidence (GMAIL-4). */
export function applyAiPatch(
  current: PlanItemDTO,
  patch: AiItemPatch,
  emailVerified?: EmailVerifiedBooking | null,
): AiPatchResult {
  const errors: FieldError[] = [];
  const refuse = (path: string, message: string) => errors.push({ path, code: "invalid", message });
  const input = structuredClone(itemInputOf(current)) as Record<string, unknown> & ItemInput;
  const hasVerifiedChange = Boolean(
    emailVerified &&
    (emailVerified.bookingStatus !== undefined ||
      emailVerified.priceLabel !== undefined ||
      emailVerified.confirmationRef !== undefined),
  );
  if (!Object.keys(patch).length && !hasVerifiedChange) refuse("", "Nothing to change: send at least one field.");
  if (patch.type !== undefined && patch.type !== current.type) {
    if (current.type === "flight")
      refuse("type", "A flight can't become another type. Delete it and add the right one.");
    else input.type = patch.type;
  }
  for (const k of ["title", "location", "notes", "links"] as const)
    if (patch[k] !== undefined) (input as Record<string, unknown>)[k] = patch[k];

  if (current.type === "flight") {
    for (const k of ["localDate", "localTime", "timeZone", "durationMinutes"] as const)
      if (patch[k] !== undefined)
        refuse(k, "A flight uses flightDetails (airports and local times) instead of this field.");
    const details = patch.flightDetails;
    if (details && input.type === "flight") {
      for (const k of ["plannedDepartureDate", "airline", "flightNumber"] as const)
        if (details[k] !== undefined) input[k] = details[k];
      for (const side of ["departure", "arrival"] as const) {
        const c = details[side];
        if (!c) continue;
        if (c.airportCode !== undefined) input[side].airportCode = c.airportCode;
        if (c.timeZone !== undefined) input[side].timeZone = c.timeZone;
        if (c.localDateTime !== undefined)
          [input[side].localDateTime, input[side].timeDisambiguation] = [c.localDateTime, null];
      }
    }
  } else {
    if (patch.flightDetails !== undefined) refuse("flightDetails", "Only a flight has flightDetails.");
    if (input.type !== "flight") {
      const when = input as Extract<ItemInput, { localDate: unknown }>;
      let rescheduled = false;
      for (const k of ["localDate", "localTime", "timeZone"] as const)
        if (patch[k] !== undefined) {
          when[k] = patch[k];
          rescheduled = true;
        }
      if (patch.durationMinutes !== undefined) when.durationMinutes = patch.durationMinutes;
      if (rescheduled) when.timeDisambiguation = null;
    }
  }

  let clearedPin = false;
  if (patch.location !== undefined && blank(patch.location) !== current.location && current.mapUrl) {
    input.mapUrl = null;
    clearedPin = true;
  }

  if (patch.bookingStatus !== undefined) {
    if (current.bookingStatus === "booked")
      refuse("bookingStatus", "This item is marked Booked, which only a person can change in Field Notes.");
    else {
      input.bookingStatus = patch.bookingStatus === "Needs booking" ? "needs_booking" : "not_required";
      if (input.bookingStatus !== "needs_booking") input.bookingDueDate = null;
    }
  }
  if (emailVerified?.bookingStatus === "booked") {
    if (input.type === "flight" && !flightReadyToBook(input))
      refuse(
        "bookingStatus",
        "Add departure and arrival airports, local times, and time zones before marking a flight Booked.",
      );
    else [input.bookingStatus, input.bookingDueDate] = ["booked", null];
  }

  if (patch.plannedPrice !== undefined) {
    if (patch.plannedPrice === null) input.plannedPrice = null;
    else {
      const old = current.plannedPrice;
      const same =
        old &&
        old.currency === patch.plannedPrice.currency &&
        trimAmount(old.amount) === trimAmount(patch.plannedPrice.amount);
      input.plannedPrice = {
        amount: patch.plannedPrice.amount,
        currency: patch.plannedPrice.currency,
        label: same ? old.label : "estimate",
      };
    }
  }
  if (emailVerified?.priceLabel !== undefined) {
    if (!input.plannedPrice) {
      if (emailVerified.priceLabel === "quote") refuse("plannedPrice", "A confirmed quote requires a planned price.");
    } else input.plannedPrice = { ...input.plannedPrice, label: emailVerified.priceLabel };
  }
  if (emailVerified?.confirmationRef !== undefined) input.confirmationRef = emailVerified.confirmationRef;
  return errors.length ? { errors } : { input: input as ItemInput, clearedPin };
}

/** Whether the merged price differs from the stored one: a new or changed price is an AI estimate (BUDGET-4). */
export const priceChanged = (before: PlanItemDTO["plannedPrice"], after: ItemInput["plannedPrice"]): boolean =>
  Boolean(
    after &&
    (!before ||
      before.currency !== after.currency ||
      trimAmount(before.amount) !== trimAmount(after.amount) ||
      before.label !== after.label),
  );

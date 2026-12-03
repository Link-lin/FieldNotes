import type { AiItemPatchDTO, AiProposedItem } from "@/shared/ai-chat";
import type { PlanItemDTO } from "@/shared/dto";
import { trimAmount } from "@/shared/money";

const cleanText = (v: string | null | undefined): string | null => {
  if (v === undefined || v === null) return null;
  const trimmed = v.trim();
  return trimmed === "" ? null : trimmed;
};

/**
 * Merges a live PlanItemDTO with a pending AI `update_item` patch so the inline editor can start
 * prefilled with the proposed post-edit values while staying strictly within `AiProposedItem`.
 */
export function mergeItemWithPatch(live: PlanItemDTO, patch: AiItemPatchDTO): AiProposedItem {
  const title = patch.title !== undefined ? patch.title : live.title;
  const location = patch.location !== undefined ? cleanText(patch.location) : live.location;
  const notes = patch.notes !== undefined ? cleanText(patch.notes) : live.notes;
  const links = patch.links !== undefined ? patch.links : live.links;
  const plannedPrice =
    patch.plannedPrice !== undefined
      ? patch.plannedPrice
      : live.plannedPrice
        ? { amount: trimAmount(live.plannedPrice.amount), currency: live.plannedPrice.currency }
        : null;

  if (live.type === "flight") {
    const f = live.flightDetails;
    const fp = patch.flightDetails;
    return {
      type: "flight",
      title,
      bookingStatus: "needs_booking",
      plannedDepartureDate:
        fp?.plannedDepartureDate !== undefined ? fp.plannedDepartureDate : (f?.plannedDepartureDate ?? null),
      airline: fp?.airline !== undefined ? cleanText(fp.airline) : (f?.airline ?? null),
      flightNumber: fp?.flightNumber !== undefined ? cleanText(fp.flightNumber) : (f?.flightNumber ?? null),
      departure: {
        airportCode:
          fp?.departure?.airportCode !== undefined ? fp.departure.airportCode : (f?.departure.airportCode ?? null),
        localDateTime:
          fp?.departure?.localDateTime !== undefined
            ? fp.departure.localDateTime
            : (f?.departure.localDateTime ?? null),
        timeZone: fp?.departure?.timeZone !== undefined ? fp.departure.timeZone : (f?.departure.timeZone ?? null),
      },
      arrival: {
        airportCode: fp?.arrival?.airportCode !== undefined ? fp.arrival.airportCode : (f?.arrival.airportCode ?? null),
        localDateTime:
          fp?.arrival?.localDateTime !== undefined ? fp.arrival.localDateTime : (f?.arrival.localDateTime ?? null),
        timeZone: fp?.arrival?.timeZone !== undefined ? fp.arrival.timeZone : (f?.arrival.timeZone ?? null),
      },
      location,
      notes,
      links,
      plannedPrice,
    };
  }

  const bookingStatus: "needs_booking" | "not_required" =
    patch.bookingStatus !== undefined
      ? patch.bookingStatus === "Needs booking"
        ? "needs_booking"
        : "not_required"
      : live.bookingStatus === "needs_booking"
        ? "needs_booking"
        : "not_required";

  return {
    type: patch.type !== undefined ? patch.type : live.type,
    title,
    bookingStatus,
    localDate: patch.localDate !== undefined ? patch.localDate : live.localDate,
    localTime: patch.localTime !== undefined ? patch.localTime : live.localTime,
    timeZone: patch.timeZone !== undefined ? patch.timeZone : live.timeZone,
    durationMinutes: patch.durationMinutes !== undefined ? patch.durationMinutes : live.durationMinutes,
    location,
    notes,
    links,
    plannedPrice,
  };
}

function sameMoney(
  a: { amount: string; currency: string } | null,
  b: { amount: string; currency: string } | null,
): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return a.currency === b.currency && trimAmount(a.amount) === trimAmount(b.amount);
}

function sameLinks(
  a: ReadonlyArray<{ label: string; url: string }>,
  b: ReadonlyArray<{ label: string; url: string }>,
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i]!.label !== b[i]!.label || a[i]!.url !== b[i]!.url) return false;
  }
  return true;
}

/**
 * Computes a minimal strict `AiItemPatchDTO` comparing an edited `AiProposedItem` against the live
 * `PlanItemDTO`, enforcing `CHAT-5` invariants (never patches `bookingStatus` when live is `booked`,
 * never converts between flight and non-flight).
 */
export function buildPatchFromEditedItem(live: PlanItemDTO, edited: AiProposedItem): AiItemPatchDTO {
  const patch: AiItemPatchDTO = {};

  if (edited.title !== live.title) patch.title = edited.title;
  if (edited.location !== live.location) patch.location = edited.location;
  if (edited.notes !== live.notes) patch.notes = edited.notes;
  if (!sameLinks(live.links, edited.links)) patch.links = edited.links;

  const livePrice = live.plannedPrice
    ? { amount: trimAmount(live.plannedPrice.amount), currency: live.plannedPrice.currency }
    : null;
  if (!sameMoney(livePrice, edited.plannedPrice)) {
    patch.plannedPrice = edited.plannedPrice;
  }

  if (live.type === "flight" && edited.type === "flight") {
    const f = live.flightDetails;
    const fd: NonNullable<AiItemPatchDTO["flightDetails"]> = {};
    if (edited.plannedDepartureDate !== (f?.plannedDepartureDate ?? null)) {
      fd.plannedDepartureDate = edited.plannedDepartureDate;
    }
    if (edited.airline !== (f?.airline ?? null)) fd.airline = edited.airline;
    if (edited.flightNumber !== (f?.flightNumber ?? null)) fd.flightNumber = edited.flightNumber;

    const dep: NonNullable<NonNullable<AiItemPatchDTO["flightDetails"]>["departure"]> = {};
    if (edited.departure.airportCode !== (f?.departure.airportCode ?? null)) {
      dep.airportCode = edited.departure.airportCode;
    }
    if (edited.departure.localDateTime !== (f?.departure.localDateTime ?? null)) {
      dep.localDateTime = edited.departure.localDateTime;
    }
    if (edited.departure.timeZone !== (f?.departure.timeZone ?? null)) {
      dep.timeZone = edited.departure.timeZone;
    }
    if (Object.keys(dep).length > 0) fd.departure = dep;

    const arr: NonNullable<NonNullable<AiItemPatchDTO["flightDetails"]>["arrival"]> = {};
    if (edited.arrival.airportCode !== (f?.arrival.airportCode ?? null)) {
      arr.airportCode = edited.arrival.airportCode;
    }
    if (edited.arrival.localDateTime !== (f?.arrival.localDateTime ?? null)) {
      arr.localDateTime = edited.arrival.localDateTime;
    }
    if (edited.arrival.timeZone !== (f?.arrival.timeZone ?? null)) {
      arr.timeZone = edited.arrival.timeZone;
    }
    if (Object.keys(arr).length > 0) fd.arrival = arr;

    if (Object.keys(fd).length > 0) patch.flightDetails = fd;
    return patch;
  }

  if (live.type !== "flight" && edited.type !== "flight") {
    if (edited.type !== live.type) patch.type = edited.type;
    if (edited.localDate !== live.localDate) patch.localDate = edited.localDate;
    if (edited.localTime !== live.localTime) patch.localTime = edited.localTime;
    if (edited.timeZone !== live.timeZone) patch.timeZone = edited.timeZone;
    if (edited.durationMinutes !== live.durationMinutes) patch.durationMinutes = edited.durationMinutes;
    if (live.bookingStatus !== "booked") {
      const nextStatus = edited.bookingStatus;
      if (nextStatus !== live.bookingStatus) {
        patch.bookingStatus = nextStatus === "needs_booking" ? "Needs booking" : "Not required";
      }
    }
  }

  return patch;
}

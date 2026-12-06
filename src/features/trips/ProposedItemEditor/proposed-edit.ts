import type { AiItemPatchDTO, AiProposedItem, ProposalFieldChange } from "@/shared/ai-chat";
import type { PlanItemDTO } from "@/shared/dto";
import { formatMoney, trimAmount } from "@/shared/money";

const cleanText = (v: string | null | undefined): string | null => v?.trim() || null;

const sameMoney = (a: { amount: string; currency: string } | null, b: { amount: string; currency: string } | null) =>
  !a && !b ? true : !a || !b ? false : a.currency === b.currency && trimAmount(a.amount) === trimAmount(b.amount);

const sameLinks = (
  a: ReadonlyArray<{ label: string; url: string }>,
  b: ReadonlyArray<{ label: string; url: string }>,
) => a.length === b.length && a.every((x, i) => x.label === b[i]!.label && x.url === b[i]!.url);

function mergeEndpoint(
  live: { airportCode: string | null; localDateTime: string | null; timeZone: string | null } | undefined,
  patch: { airportCode?: string | null; localDateTime?: string | null; timeZone?: string | null } | undefined,
) {
  return {
    airportCode: patch?.airportCode !== undefined ? patch.airportCode : (live?.airportCode ?? null),
    localDateTime: patch?.localDateTime !== undefined ? patch.localDateTime : (live?.localDateTime ?? null),
    timeZone: patch?.timeZone !== undefined ? patch.timeZone : (live?.timeZone ?? null),
  };
}

function diffEndpoint(
  live: { airportCode: string | null; localDateTime: string | null; timeZone: string | null } | undefined,
  edited: { airportCode: string | null; localDateTime: string | null; timeZone: string | null },
) {
  const out: { airportCode?: string | null; localDateTime?: string | null; timeZone?: string | null } = {};
  if (edited.airportCode !== (live?.airportCode ?? null)) out.airportCode = edited.airportCode;
  if (edited.localDateTime !== (live?.localDateTime ?? null)) out.localDateTime = edited.localDateTime;
  if (edited.timeZone !== (live?.timeZone ?? null)) out.timeZone = edited.timeZone;
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Merges a live PlanItemDTO with a pending AI `update_item` patch while staying within `AiProposedItem`. */
export function mergeItemWithPatch(live: PlanItemDTO, patch: AiItemPatchDTO): AiProposedItem {
  const common = {
    title: patch.title !== undefined ? patch.title : live.title,
    location: patch.location !== undefined ? cleanText(patch.location) : live.location,
    notes: patch.notes !== undefined ? cleanText(patch.notes) : live.notes,
    links: patch.links !== undefined ? patch.links : live.links,
    plannedPrice:
      patch.plannedPrice !== undefined
        ? patch.plannedPrice
        : live.plannedPrice
          ? { amount: trimAmount(live.plannedPrice.amount), currency: live.plannedPrice.currency }
          : null,
  };

  if (live.type === "flight") {
    const [f, fp] = [live.flightDetails, patch.flightDetails];
    return {
      ...common,
      type: "flight",
      bookingStatus: "needs_booking",
      plannedDepartureDate:
        fp?.plannedDepartureDate !== undefined ? fp.plannedDepartureDate : (f?.plannedDepartureDate ?? null),
      airline: fp?.airline !== undefined ? cleanText(fp.airline) : (f?.airline ?? null),
      flightNumber: fp?.flightNumber !== undefined ? cleanText(fp.flightNumber) : (f?.flightNumber ?? null),
      departure: mergeEndpoint(f?.departure, fp?.departure),
      arrival: mergeEndpoint(f?.arrival, fp?.arrival),
    };
  }

  return {
    ...common,
    type: patch.type !== undefined ? patch.type : live.type,
    bookingStatus:
      patch.bookingStatus !== undefined
        ? patch.bookingStatus === "Needs booking"
          ? "needs_booking"
          : "not_required"
        : live.bookingStatus === "needs_booking"
          ? "needs_booking"
          : "not_required",
    localDate: patch.localDate !== undefined ? patch.localDate : live.localDate,
    localTime: patch.localTime !== undefined ? patch.localTime : live.localTime,
    timeZone: patch.timeZone !== undefined ? patch.timeZone : live.timeZone,
    durationMinutes: patch.durationMinutes !== undefined ? patch.durationMinutes : live.durationMinutes,
  };
}

/** Computes a minimal strict `AiItemPatchDTO` comparing an edited item against the live item (`CHAT-5`). */
export function buildPatchFromEditedItem(
  live: PlanItemDTO,
  edited: AiProposedItem,
  options?: { preservePrice?: boolean },
): AiItemPatchDTO {
  const patch: AiItemPatchDTO = {};
  if (edited.title !== live.title) patch.title = edited.title;
  if (edited.location !== live.location) patch.location = edited.location;
  if (edited.notes !== live.notes) patch.notes = edited.notes;
  if (!sameLinks(live.links, edited.links)) patch.links = edited.links;

  const livePrice = live.plannedPrice
    ? { amount: trimAmount(live.plannedPrice.amount), currency: live.plannedPrice.currency }
    : null;
  if (!sameMoney(livePrice, edited.plannedPrice) || (options?.preservePrice && edited.plannedPrice !== null))
    patch.plannedPrice = edited.plannedPrice;

  if (live.type === "flight" && edited.type === "flight") {
    const f = live.flightDetails;
    const fd: NonNullable<AiItemPatchDTO["flightDetails"]> = {};
    if (edited.plannedDepartureDate !== (f?.plannedDepartureDate ?? null))
      fd.plannedDepartureDate = edited.plannedDepartureDate;
    if (edited.airline !== (f?.airline ?? null)) fd.airline = edited.airline;
    if (edited.flightNumber !== (f?.flightNumber ?? null)) fd.flightNumber = edited.flightNumber;
    const dep = diffEndpoint(f?.departure, edited.departure);
    const arr = diffEndpoint(f?.arrival, edited.arrival);
    if (dep) fd.departure = dep;
    if (arr) fd.arrival = arr;
    if (Object.keys(fd).length > 0) patch.flightDetails = fd;
    return patch;
  }

  if (live.type !== "flight" && edited.type !== "flight") {
    if (edited.type !== live.type) patch.type = edited.type;
    if (edited.localDate !== live.localDate) patch.localDate = edited.localDate;
    if (edited.localTime !== live.localTime) patch.localTime = edited.localTime;
    if (edited.timeZone !== live.timeZone) patch.timeZone = edited.timeZone;
    if (edited.durationMinutes !== live.durationMinutes) patch.durationMinutes = edited.durationMinutes;
    if (live.bookingStatus !== "booked" && edited.bookingStatus !== live.bookingStatus)
      patch.bookingStatus = edited.bookingStatus === "needs_booking" ? "Needs booking" : "Not required";
  }

  return patch;
}

const BOOKING_LABELS = { not_required: "Not required", needs_booking: "Needs booking", booked: "Booked" } as const;

/** Computes client-side before -> after diff rows for a staged `update_item` pre-apply edit. */
export function buildPatchFieldChangesPreview(live: PlanItemDTO, edited: AiProposedItem): ProposalFieldChange[] {
  const fmtP = (p: { amount: string; currency: string } | null) => (p ? formatMoney(p.amount, p.currency) : null);
  const lnk = (ls: ReadonlyArray<{ label: string }>) => (ls.length ? ls.map((l) => l.label).join(", ") : null);
  const pairs: Array<[string, string | null, string | null]> = [
    ["Title", live.title, edited.title],
    ["Type", live.type, edited.type],
    ["Location", live.location, edited.location],
    ["Notes", live.notes, edited.notes],
    ["Links", lnk(live.links), lnk(edited.links)],
    ["Price", fmtP(live.plannedPrice), fmtP(edited.plannedPrice)],
  ];
  if (live.bookingStatus !== "booked") {
    pairs.push(["Booking", BOOKING_LABELS[live.bookingStatus], BOOKING_LABELS[edited.bookingStatus]]);
  }
  if (live.type === "flight" && edited.type === "flight") {
    const f = live.flightDetails;
    pairs.push(
      ["Planned departure", f?.plannedDepartureDate ?? null, edited.plannedDepartureDate],
      ["Airline", f?.airline ?? null, edited.airline],
      ["Flight number", f?.flightNumber ?? null, edited.flightNumber],
      ["Departure airport", f?.departure.airportCode ?? null, edited.departure.airportCode],
      ["Departure time", f?.departure.localDateTime ?? null, edited.departure.localDateTime],
      ["Departure time zone", f?.departure.timeZone ?? null, edited.departure.timeZone],
      ["Arrival airport", f?.arrival.airportCode ?? null, edited.arrival.airportCode],
      ["Arrival time", f?.arrival.localDateTime ?? null, edited.arrival.localDateTime],
      ["Arrival time zone", f?.arrival.timeZone ?? null, edited.arrival.timeZone],
    );
  } else if (live.type !== "flight" && edited.type !== "flight") {
    const dur = (n: number | null) => (n !== null ? `${n} min` : null);
    pairs.push(
      ["Date", live.localDate, edited.localDate],
      ["Time", live.localTime, edited.localTime],
      ["Time zone", live.timeZone, edited.timeZone],
      ["Duration", dur(live.durationMinutes), dur(edited.durationMinutes)],
    );
  }
  return pairs
    .filter(([, b, a]) => b !== a)
    .slice(0, 30)
    .map(([field, before, after]) => ({ field, before, after }));
}

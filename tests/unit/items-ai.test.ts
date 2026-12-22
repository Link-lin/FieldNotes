import { describe, expect, it } from "vitest";
import { aiItemPatchSchema, applyAiPatch, priceChanged } from "@/server/modules/items/items.ai";
import type { PlanItemDTO } from "@/shared/dto";

function makeActivity(over: Partial<PlanItemDTO> = {}): PlanItemDTO {
  return {
    id: "item-1",
    version: 1,
    type: "activity",
    title: "Fushimi Inari at sunrise",
    source: "ai",
    reviewedAt: null,
    outcome: null,
    location: "Fushimi Inari Taisha, Kyoto",
    notes: "Go early",
    links: [{ label: "Official site", url: "https://inari.jp" }],
    mapUrl: "https://www.openstreetmap.org/?mlat=34.9671&mlon=135.7727#map=16/34.9671/135.7727",
    mapProvider: "OpenStreetMap",
    coordinates: { latitude: 34.9671, longitude: 135.7727, source: "map_link" },
    bookingStatus: "needs_booking",
    bookingDueDate: "2026-10-01",
    bookingDueState: "upcoming",
    plannedPrice: { amount: "45.00", currency: "USD", label: "quote", source: "owner" },
    paidPrice: null,
    confirmationRef: null,
    localDate: "2026-11-17",
    localTime: "07:00",
    timeZone: null,
    timeDisambiguation: "earlier",
    durationMinutes: 120,
    timelineDate: "2026-11-17",
    sortInstant: "2026-11-16T22:00:00.000Z",
    flightDetails: null,
    createdAt: "2026-09-26T12:00:00.000Z",
    updatedAt: "2026-09-26T12:00:00.000Z",
    ...over,
  };
}

function makeFlight(over: Partial<PlanItemDTO> = {}): PlanItemDTO {
  return {
    ...makeActivity(),
    id: "flight-1",
    type: "flight",
    title: "SFO to HND",
    location: null,
    mapUrl: null,
    mapProvider: null,
    coordinates: null,
    localDate: null,
    localTime: null,
    timeZone: null,
    timeDisambiguation: null,
    durationMinutes: null,
    flightDetails: {
      plannedDepartureDate: "2026-11-15",
      airline: "ANA",
      flightNumber: "NH 7",
      departure: {
        airportCode: "SFO",
        localDateTime: "2026-11-15T12:15",
        timeZone: "America/Los_Angeles",
        timeDisambiguation: "earlier",
      },
      arrival: {
        airportCode: "HND",
        localDateTime: "2026-11-16T16:35",
        timeZone: "Asia/Tokyo",
        timeDisambiguation: null,
      },
    },
    ...over,
  };
}

describe("aiItemPatchSchema (CHAT-5)", () => {
  it("refuses marking an item Booked", () => {
    expect(aiItemPatchSchema.safeParse({ bookingStatus: "Booked" }).success).toBe(false);
    expect(aiItemPatchSchema.safeParse({ bookingStatus: "booked" }).success).toBe(false);
    expect(aiItemPatchSchema.safeParse({ bookingStatus: "Needs booking" }).success).toBe(true);
    expect(aiItemPatchSchema.safeParse({ bookingStatus: "Not required" }).success).toBe(true);
  });

  it("refuses changing type to flight and rejects unknown/disallowed fields", () => {
    expect(aiItemPatchSchema.safeParse({ type: "flight" }).success).toBe(false);
    expect(aiItemPatchSchema.safeParse({ mapUrl: "https://maps.google.com/?q=35,135" }).success).toBe(false);
    expect(aiItemPatchSchema.safeParse({ coordinates: { lat: 35, lon: 135 } }).success).toBe(false);
    expect(aiItemPatchSchema.safeParse({ bookingDueDate: "2026-10-01" }).success).toBe(false);
    expect(
      aiItemPatchSchema.safeParse({ plannedPrice: { amount: "100", currency: "USD", label: "quote" } }).success,
    ).toBe(false);
  });
});

describe("applyAiPatch (CHAT-5)", () => {
  it("rejects an empty patch", () => {
    const res = applyAiPatch(makeActivity(), {});
    expect("errors" in res).toBe(true);
    if ("errors" in res) expect(res.errors[0]?.path).toBe("");
  });

  it("refuses modifying a user-Booked item's bookingStatus while allowing non-booking edits", () => {
    const booked = makeActivity({ bookingStatus: "booked", bookingDueDate: null });
    const refused = applyAiPatch(booked, { bookingStatus: "Needs booking" });
    expect("errors" in refused).toBe(true);
    if ("errors" in refused) {
      expect(refused.errors[0]).toMatchObject({ path: "bookingStatus", code: "invalid" });
    }

    const allowed = applyAiPatch(booked, { notes: "Meet at main gate" });
    expect("input" in allowed).toBe(true);
    if ("input" in allowed) {
      expect(allowed.input.bookingStatus).toBe("booked");
      expect(allowed.input.notes).toBe("Meet at main gate");
    }
  });

  it("clears bookingDueDate when AI changes needs_booking to Not required", () => {
    const res = applyAiPatch(makeActivity(), { bookingStatus: "Not required" });
    expect("input" in res).toBe(true);
    if ("input" in res) {
      expect(res.input.bookingStatus).toBe("not_required");
      expect(res.input.bookingDueDate).toBeNull();
    }
  });

  it("refuses changing a flight to another type", () => {
    const res = applyAiPatch(makeFlight(), { type: "transport" });
    expect("errors" in res).toBe(true);
    if ("errors" in res) {
      expect(res.errors[0]).toMatchObject({ path: "type", code: "invalid" });
    }
  });

  it("refuses flightDetails on a non-flight item", () => {
    const res = applyAiPatch(makeActivity(), { flightDetails: { airline: "JAL" } });
    expect("errors" in res).toBe(true);
    if ("errors" in res) {
      expect(res.errors[0]).toMatchObject({ path: "flightDetails", code: "invalid" });
    }
  });

  it("refuses non-flight schedule fields on a flight item", () => {
    const res = applyAiPatch(makeFlight(), {
      localDate: "2026-11-16",
      localTime: "10:00",
      timeZone: "Asia/Tokyo",
      durationMinutes: 60,
    });
    expect("errors" in res).toBe(true);
    if ("errors" in res) {
      expect(res.errors.map((e) => e.path)).toEqual(["localDate", "localTime", "timeZone", "durationMinutes"]);
    }
  });

  it("updates flightDetails cleanly and clears timeDisambiguation when localDateTime changes", () => {
    const res = applyAiPatch(makeFlight(), {
      flightDetails: {
        flightNumber: "NH 107",
        departure: { localDateTime: "2026-11-15T13:00" },
      },
    });
    expect("input" in res).toBe(true);
    if ("input" in res && res.input.type === "flight") {
      expect(res.input.flightNumber).toBe("NH 107");
      expect(res.input.airline).toBe("ANA");
      expect(res.input.departure.localDateTime).toBe("2026-11-15T13:00");
      expect(res.input.departure.timeDisambiguation).toBeNull();
      expect(res.input.arrival.airportCode).toBe("HND");
    }
  });

  it("clears map pin when location changes and keeps it when location is unchanged", () => {
    const moved = applyAiPatch(makeActivity(), { location: "Kiyomizu-dera, Kyoto" });
    expect("input" in moved).toBe(true);
    if ("input" in moved) {
      expect(moved.clearedPin).toBe(true);
      expect(moved.input.mapUrl).toBeNull();
    }

    const samePlace = applyAiPatch(makeActivity(), { location: " Fushimi Inari Taisha, Kyoto " });
    expect("input" in samePlace).toBe(true);
    if ("input" in samePlace) {
      expect(samePlace.clearedPin).toBe(false);
      expect(samePlace.input.mapUrl).toBe(makeActivity().mapUrl);
    }
  });

  it("marks new or changed prices as estimate while preserving an unchanged quote", () => {
    const current = makeActivity();
    const changed = applyAiPatch(current, { plannedPrice: { amount: "60", currency: "USD" } });
    expect("input" in changed).toBe(true);
    if ("input" in changed) {
      expect(changed.input.plannedPrice).toEqual({ amount: "60", currency: "USD", label: "estimate" });
      expect(priceChanged(current.plannedPrice, changed.input.plannedPrice)).toBe(true);
    }

    const unchanged = applyAiPatch(current, { plannedPrice: { amount: "45", currency: "USD" } });
    expect("input" in unchanged).toBe(true);
    if ("input" in unchanged) {
      expect(unchanged.input.plannedPrice).toEqual({ amount: "45", currency: "USD", label: "quote" });
      expect(priceChanged(current.plannedPrice, unchanged.input.plannedPrice)).toBe(false);
    }

    const cleared = applyAiPatch(current, { plannedPrice: null });
    expect("input" in cleared).toBe(true);
    if ("input" in cleared) {
      expect(cleared.input.plannedPrice).toBeNull();
      expect(priceChanged(current.plannedPrice, cleared.input.plannedPrice)).toBe(false);
    }
  });

  it("clears non-flight timeDisambiguation when rescheduled", () => {
    const res = applyAiPatch(makeActivity(), { localTime: "08:30" });
    expect("input" in res).toBe(true);
    if ("input" in res && res.input.type !== "flight") {
      expect(res.input.localTime).toBe("08:30");
      expect(res.input.timeDisambiguation).toBeNull();
    }
  });
});

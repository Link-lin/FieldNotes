import { describe, expect, it } from "vitest";
import type { PlanItemDTO } from "@/shared/dto";
import { parseMapUrl } from "@/shared/map-links";
import { parsePastedIdeaLink, parseQuickAdd, pickTodayFocus, shiftLocalTime } from "@/shared/quick-add";

function makeItem(over: Partial<PlanItemDTO> = {}): PlanItemDTO {
  return {
    id: "item-1",
    version: 1,
    type: "activity",
    title: "Fushimi Inari",
    source: "manual",
    reviewedAt: null,
    location: null,
    notes: null,
    links: [],
    mapUrl: null,
    mapProvider: null,
    coordinates: null,
    bookingStatus: "not_required",
    bookingDueDate: null,
    bookingDueState: null,
    plannedPrice: null,
    paidPrice: null,
    confirmationRef: null,
    localDate: "2026-12-15",
    localTime: "09:00",
    timeZone: null,
    timeDisambiguation: null,
    durationMinutes: null,
    timelineDate: "2026-12-15",
    sortInstant: "2026-12-15T00:00:00.000Z", // 09:00 Asia/Tokyo
    flightDetails: null,
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
    ...over,
  };
}

describe("parseQuickAdd (PLAN-9)", () => {
  it("parses 24h and 12h leading times accurately including 12am/12pm", () => {
    expect(parseQuickAdd("9:30 Coffee at Arsicault")).toEqual({
      title: "Coffee at Arsicault",
      localTime: "09:30",
      type: "activity",
      mapUrl: null,
      location: null,
    });
    expect(parseQuickAdd("09:15 Morning museum")).toMatchObject({ localTime: "09:15", title: "Morning museum" });
    expect(parseQuickAdd("19:00 Izakaya")).toMatchObject({ localTime: "19:00", title: "Izakaya" });
    expect(parseQuickAdd("9am Bakery")).toMatchObject({ localTime: "09:00", title: "Bakery" });
    expect(parseQuickAdd("9:30am Matcha tasting")).toMatchObject({ localTime: "09:30", title: "Matcha tasting" });
    expect(parseQuickAdd("7 pm Dinner at Rich Table")).toMatchObject({
      localTime: "19:00",
      title: "Dinner at Rich Table",
    });
    expect(parseQuickAdd("12:30pm Ferry crossing")).toMatchObject({ localTime: "12:30", title: "Ferry crossing" });
    expect(parseQuickAdd("12pm Noon check-in")).toMatchObject({ localTime: "12:00", title: "Noon check-in" });
    expect(parseQuickAdd("12am Midnight ramen")).toMatchObject({ localTime: "00:00", title: "Midnight ramen" });
    expect(parseQuickAdd("12:15am Late arrival")).toMatchObject({ localTime: "00:15", title: "Late arrival" });
  });

  it("does not misparse ordinary numbers or invalid clock values as times", () => {
    expect(parseQuickAdd("7 Eleven snack")).toEqual({
      title: "7 Eleven snack",
      localTime: null,
      type: "activity",
      mapUrl: null,
      location: null,
    });
    expect(parseQuickAdd("25:00 Meeting")).toMatchObject({ localTime: null, title: "25:00 Meeting" });
    expect(parseQuickAdd("13pm Tea")).toMatchObject({ localTime: null, title: "13pm Tea" });
    expect(parseQuickAdd("9amigos hangout")).toMatchObject({ localTime: null, title: "9amigos hangout" });
  });

  it("parses explicit · type and #type hints and respects fallbackType", () => {
    expect(parseQuickAdd("18:30 Dinner at Kikunoi · meal")).toMatchObject({
      localTime: "18:30",
      title: "Dinner at Kikunoi",
      type: "meal",
    });
    expect(parseQuickAdd("Shinkansen to Kyoto #transport")).toMatchObject({
      localTime: null,
      title: "Shinkansen to Kyoto",
      type: "transport",
    });
    expect(parseQuickAdd("Ryokan check-in · LODGING")).toMatchObject({
      title: "Ryokan check-in",
      type: "lodging",
    });
    expect(parseQuickAdd("Souvenir shop #other")).toMatchObject({
      title: "Souvenir shop",
      type: "other",
    });
    expect(parseQuickAdd("Sunset walk", "meal")).toMatchObject({
      title: "Sunset walk",
      type: "meal",
    });
  });

  it("extracts embedded recognized map URLs, strips tracking params, and falls back to place title", () => {
    const pastedOnly = parseQuickAdd(
      "09:30 https://www.google.com/maps/place/Arsicault+Bakery/@37.7834,-122.4593,17z?utm_source=ig&entry=ttu · meal",
    );
    expect(pastedOnly).toEqual({
      title: "Arsicault Bakery",
      localTime: "09:30",
      type: "meal",
      mapUrl: "https://www.google.com/maps/place/Arsicault+Bakery/@37.7834,-122.4593,17z",
      location: "Arsicault Bakery",
    });

    const withCustomTitle = parseQuickAdd(
      "7pm Pastries with Sam https://maps.apple.com/?q=Tartine+Bakery&ll=37.7614,-122.4241&fbclid=xyz #meal",
    );
    expect(withCustomTitle).toEqual({
      title: "Pastries with Sam",
      localTime: "19:00",
      type: "meal",
      mapUrl: "https://maps.apple.com/?q=Tartine+Bakery&ll=37.7614%2C-122.4241",
      location: "Tartine Bakery",
    });

    // Non-map web URL is NOT extracted as mapUrl
    const nonMap = parseQuickAdd("Book tickets https://tabelog.com/en/kyoto/");
    expect(nonMap).toEqual({
      title: "Book tickets https://tabelog.com/en/kyoto/",
      localTime: null,
      type: "activity",
      mapUrl: null,
      location: null,
    });
  });

  it("strips NUL bytes, rejects empty inputs, and caps title at 200 chars", () => {
    expect(parseQuickAdd("")).toBeNull();
    expect(parseQuickAdd("   \u0000  ")).toBeNull();
    expect(parseQuickAdd("09:30")).toBeNull();
    expect(parseQuickAdd("· meal")).toBeNull();

    expect(parseQuickAdd("09:00 \u0000Coffee\u0000")).toMatchObject({
      localTime: "09:00",
      title: "Coffee",
    });
    const longTitle = "A".repeat(250);
    expect(parseQuickAdd(longTitle)?.title).toHaveLength(200);
  });
});

describe("shiftLocalTime (PLAN-10)", () => {
  it("shifts valid HH:MM times within the same calendar day", () => {
    expect(shiftLocalTime("09:00", 30)).toBe("09:30");
    expect(shiftLocalTime("09:00", -30)).toBe("08:30");
    expect(shiftLocalTime("00:30", -30)).toBe("00:00");
    expect(shiftLocalTime("23:29", 30)).toBe("23:59");
  });

  it("returns null when shifting across midnight or given invalid inputs", () => {
    expect(shiftLocalTime("00:15", -30)).toBeNull();
    expect(shiftLocalTime("00:00", -30)).toBeNull();
    expect(shiftLocalTime("23:45", 30)).toBeNull();
    expect(shiftLocalTime("23:30", 30)).toBeNull();
    expect(shiftLocalTime("25:00", 30)).toBeNull();
    expect(shiftLocalTime("9:30", 30)).toBeNull();
    expect(shiftLocalTime("12:00", Number.NaN)).toBeNull();
  });
});

describe("parsePastedIdeaLink & parseMapUrl (IDEA-3)", () => {
  it("validates recognized map URLs and extracts clean human place names + coordinates", () => {
    expect(parseMapUrl("https://tabelog.com/kyoto/1")).toBeNull();
    expect(parseMapUrl("http://www.google.com/maps/@35,135,15z")).toBeNull();

    const gPlace = parsePastedIdeaLink(
      "https://www.google.com/maps/place/Fushimi+Inari+Taisha%20Shrine/@34.9671,135.7727,17z?entry=ttu&g_ep=abc",
    );
    expect(gPlace).toEqual({
      url: "https://www.google.com/maps/place/Fushimi+Inari+Taisha%20Shrine/@34.9671,135.7727,17z",
      label: "Google Maps",
      suggestedTitle: "Fushimi Inari Taisha Shrine",
      suggestedLocation: "Fushimi Inari Taisha Shrine",
      isMapUrl: true,
      coordinates: [34.9671, 135.7727],
    });

    const gQuery = parsePastedIdeaLink("https://www.google.com/maps/search/?api=1&query=Nishiki+Market&utm_source=x");
    expect(gQuery).toEqual({
      url: "https://www.google.com/maps/search/?api=1&query=Nishiki+Market",
      label: "Google Maps",
      suggestedTitle: "Nishiki Market",
      suggestedLocation: "Nishiki Market",
      isMapUrl: true,
      coordinates: null,
    });

    // Pure coordinate query is NOT treated as a human place name
    const gCoords = parsePastedIdeaLink("https://maps.google.com/?q=21.27,-157.82");
    expect(gCoords).toEqual({
      url: "https://maps.google.com/?q=21.27,-157.82",
      label: "Google Maps",
      suggestedTitle: "Google Maps",
      suggestedLocation: null,
      isMapUrl: true,
      coordinates: [21.27, -157.82],
    });

    const apple = parsePastedIdeaLink("https://maps.apple.com/?ll=38.7139,-9.1335&q=Alfama+Miradouro");
    expect(apple).toEqual({
      url: "https://maps.apple.com/?ll=38.7139,-9.1335&q=Alfama+Miradouro",
      label: "Apple Maps",
      suggestedTitle: "Alfama Miradouro",
      suggestedLocation: "Alfama Miradouro",
      isMapUrl: true,
      coordinates: [38.7139, -9.1335],
    });

    const osm = parsePastedIdeaLink(
      "https://www.openstreetmap.org/?mlat=34.9671&mlon=135.7727#map=16/34.9671/135.7727",
    );
    expect(osm).toEqual({
      url: "https://www.openstreetmap.org/?mlat=34.9671&mlon=135.7727#map=16/34.9671/135.7727",
      label: "OpenStreetMap",
      suggestedTitle: "OpenStreetMap",
      suggestedLocation: null,
      isMapUrl: true,
      coordinates: [34.9671, 135.7727],
    });
  });

  it("derives readable hostname titles for general web URLs and rejects unsafe schemes", () => {
    expect(parsePastedIdeaLink("https://tabelog.com/en/kyoto/A2601/")).toEqual({
      url: "https://tabelog.com/en/kyoto/A2601/",
      label: "tabelog.com",
      suggestedTitle: "Tabelog",
      suggestedLocation: null,
      isMapUrl: false,
      coordinates: null,
    });

    expect(parsePastedIdeaLink("javascript:alert(1)")).toBeNull();
    expect(parsePastedIdeaLink("data:text/html,<script>alert(1)</script>")).toBeNull();
    expect(parsePastedIdeaLink("https://user:pass@maps.google.com/?q=Kyoto")).toBeNull();
    expect(parsePastedIdeaLink("https://maps.google.com/?q=Kyoto\u0000")).toBeNull();
    expect(parsePastedIdeaLink("not a url")).toBeNull();
  });
});

describe("pickTodayFocus (TRIP-14)", () => {
  const trip = { today: "2026-12-15", timeZone: "Asia/Tokyo" };

  it("returns empty when nothing is scheduled today", () => {
    const otherDay = makeItem({ timelineDate: "2026-12-16" });
    expect(pickTodayFocus([otherDay], trip, Date.parse("2026-12-15T01:00:00.000Z"))).toEqual({ kind: "empty" });
  });

  it("returns now for an active timed event (default 60m, explicit duration, or flight arrival)", () => {
    const morning = makeItem({
      id: "a",
      sortInstant: "2026-12-15T00:00:00.000Z", // 09:00 - 10:00 (default 60m)
      durationMinutes: null,
    });
    const flight = makeItem({
      id: "flt",
      type: "flight",
      title: "HND to CTS",
      sortInstant: "2026-12-15T02:00:00.000Z", // 11:00 Tokyo
      flightDetails: {
        plannedDepartureDate: null,
        airline: "ANA",
        flightNumber: "NH59",
        departure: {
          airportCode: "HND",
          localDateTime: "2026-12-15T11:00",
          timeZone: "Asia/Tokyo",
          timeDisambiguation: null,
        },
        arrival: {
          airportCode: "CTS",
          localDateTime: "2026-12-15T12:35",
          timeZone: "Asia/Tokyo",
          timeDisambiguation: null,
        },
      },
    });

    // During default 60m event (09:20 -> 40 min left)
    expect(pickTodayFocus([morning, flight], trip, Date.parse("2026-12-15T00:20:00.000Z"))).toEqual({
      kind: "now",
      item: morning,
      minutesLeft: 40,
    });

    // Between morning and flight (10:15 -> 45 min until flight)
    expect(pickTodayFocus([morning, flight], trip, Date.parse("2026-12-15T01:15:00.000Z"))).toEqual({
      kind: "next",
      item: flight,
      minutesUntil: 45,
    });

    // In-flight at 11:50 -> 45 min left until 12:35 arrival
    expect(pickTodayFocus([morning, flight], trip, Date.parse("2026-12-15T02:50:00.000Z"))).toEqual({
      kind: "now",
      item: flight,
      minutesLeft: 45,
    });

    // After all timed events end -> done
    expect(pickTodayFocus([morning, flight], trip, Date.parse("2026-12-15T04:00:00.000Z"))).toEqual({ kind: "done" });
  });

  it("caps multi-night lodging check-in duration so it does not block later dinner", () => {
    const hotel = makeItem({
      id: "hotel",
      type: "lodging",
      title: "Check-in Park Hyatt",
      sortInstant: "2026-12-15T06:00:00.000Z", // 15:00 Tokyo
      durationMinutes: 4320, // 3 nights
    });
    const dinner = makeItem({
      id: "dinner",
      type: "meal",
      title: "Kikunoi Dinner",
      sortInstant: "2026-12-15T10:00:00.000Z", // 19:00 Tokyo
      durationMinutes: 120,
    });

    // At 17:30 Tokyo (after 15:00-16:00 check-in), focus should be Next: dinner in 90m!
    expect(pickTodayFocus([hotel, dinner], trip, Date.parse("2026-12-15T08:30:00.000Z"))).toEqual({
      kind: "next",
      item: dinner,
      minutesUntil: 90,
    });
  });

  it("returns unscheduled when only untimed items remain today", () => {
    const untimed = makeItem({ id: "u1", localTime: null, sortInstant: null });
    expect(pickTodayFocus([untimed], trip, Date.parse("2026-12-15T05:00:00.000Z"))).toEqual({
      kind: "unscheduled",
      items: [untimed],
    });
  });
});

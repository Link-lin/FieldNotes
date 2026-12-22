import { describe, expect, it } from "vitest";
import type { PlanItemDTO, TripDayNoteDTO } from "@/shared/dto";
import { buildTripIcs, escapeIcsText, foldIcsLine, icsFilename } from "@/shared/ics";

const encoder = new TextEncoder();

const sampleTrip = {
  title: "Kyoto & Tokyo, Autumn; 2026",
  destination: "Kyoto, Japan",
  startDate: "2026-11-15",
  endDate: "2026-11-18",
  timeZone: "Asia/Tokyo",
};

function makeItem(over: Partial<PlanItemDTO> = {}): PlanItemDTO {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    version: 1,
    type: "activity",
    title: "Fushimi Inari at sunrise",
    source: "manual",
    reviewedAt: null,
    outcome: null,
    location: "Fushimi Inari Taisha, Kyoto",
    notes: "Bring comfortable shoes.\nArrive early; beat crowds.",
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
    localDate: "2026-11-15",
    localTime: "07:00",
    timeZone: null,
    timeDisambiguation: null,
    durationMinutes: 90,
    timelineDate: "2026-11-15",
    sortInstant: "2026-11-14T22:00:00.000Z", // 07:00 Asia/Tokyo
    flightDetails: null,
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-02T12:30:00.000Z",
    ...over,
  };
}

function unfoldIcs(ics: string): string[] {
  return ics.replace(/\r\n /g, "").split("\r\n");
}

describe("ICS escaping, folding, and filename helpers (TRIP-12)", () => {
  it("escapes backslashes, semicolons, commas, and newlines per RFC 5545", () => {
    expect(escapeIcsText("A, B; C\\D\r\nLine 2\nLine 3")).toBe("A\\, B\\; C\\\\D\\nLine 2\\nLine 3");
  });

  it("folds lines strictly to <= 75 UTF-8 octets without splitting multi-byte characters", () => {
    const emojiLine = `DESCRIPTION:${"京都⛩️".repeat(25)}`;
    const folded = foldIcsLine(emojiLine);
    const physicalLines = folded.split("\r\n");
    expect(physicalLines.length).toBeGreaterThan(2);
    for (let i = 0; i < physicalLines.length; i++) {
      const line = physicalLines[i]!;
      expect(encoder.encode(line).length).toBeLessThanOrEqual(75);
      if (i > 0) expect(line.startsWith(" ")).toBe(true);
    }
    // Unfolding must round-trip losslessly.
    expect(folded.replace(/\r\n /g, "")).toBe(emojiLine);
  });

  it("produces clean, header-safe attachment filenames", () => {
    expect(icsFilename("Kyoto & Tokyo — Autumn 2026!")).toBe("kyoto-tokyo-autumn-2026.ics");
    expect(icsFilename("Kauaʻi", "2026-11-15")).toBe("kaua-i-2026-11-15.ics");
    expect(icsFilename("東京旅行")).toBe("trip.ics");
    expect(icsFilename('Bad"\r\nHeader')).toBe("bad-header.ics");
  });
});

describe("buildTripIcs (TRIP-12)", () => {
  it("exports timed items, exact flights, unscheduled all-day items, multi-night lodging, and day notes with CRLF and <=75 octets", () => {
    const flightItem = makeItem({
      id: "22222222-2222-4222-8222-222222222222",
      type: "flight",
      title: "SFO to HND",
      location: null,
      notes: "Confirmation ABC123",
      localDate: null,
      localTime: null,
      durationMinutes: null,
      timelineDate: "2026-11-15",
      sortInstant: "2026-11-15T19:30:00.000Z", // 11:30 America/Los_Angeles (PST = UTC-8)
      flightDetails: {
        plannedDepartureDate: null,
        airline: "ANA",
        flightNumber: "NH7",
        departure: {
          airportCode: "SFO",
          localDateTime: "2026-11-15T11:30",
          timeZone: "America/Los_Angeles",
          timeDisambiguation: null,
        },
        arrival: {
          airportCode: "HND",
          localDateTime: "2026-11-16T15:45",
          timeZone: "Asia/Tokyo", // UTC+9 -> 2026-11-16T06:45:00Z
          timeDisambiguation: null,
        },
      },
    });

    const unscheduledItem = makeItem({
      id: "33333333-3333-4333-8333-333333333333",
      type: "activity",
      title: "Explore Nishiki Market",
      location: "Nishiki Market",
      notes: null,
      localDate: "2026-11-16",
      localTime: null,
      durationMinutes: null,
      timelineDate: "2026-11-16",
      sortInstant: null,
    });

    const lodgingItem = makeItem({
      id: "44444444-4444-4444-8444-444444444444",
      type: "lodging",
      title: "Hoshinoya Kyoto",
      location: "Arashiyama, Kyoto",
      notes: "Boat check-in at Togetsukyo Bridge",
      localDate: "2026-11-15",
      localTime: null,
      durationMinutes: 4320, // 3 nights
      timelineDate: "2026-11-15",
      sortInstant: null,
    });

    const undatedItem = makeItem({
      id: "55555555-5555-4555-8555-555555555555",
      title: "Buy ICOCA card",
      localDate: null,
      localTime: null,
      timelineDate: null,
      sortInstant: null,
    });

    const dayNotes: Record<string, TripDayNoteDTO> = {
      "2026-11-15": { title: "Arrival & shrines", note: "Keep JR Pass handy" },
      "2026-11-16": { title: "Markets", note: null },
    };

    const ics = buildTripIcs(
      sampleTrip,
      [makeItem(), flightItem, unscheduledItem, lodgingItem, undatedItem],
      dayNotes,
      { now: new Date("2026-10-10T00:00:00Z") },
    );

    // Must use CRLF line endings exclusively and respect 75-octet limit
    expect(ics.endsWith("\r\n")).toBe(true);
    const rawLines = ics.slice(0, -2).split("\r\n");
    for (const line of rawLines) {
      expect(line.includes("\n") || line.includes("\r")).toBe(false);
      expect(encoder.encode(line).length).toBeLessThanOrEqual(75);
    }

    const lines = unfoldIcs(ics);
    expect(lines).toContain("BEGIN:VCALENDAR");
    expect(lines).toContain("PRODID:-//Field Notes//Travel Planner//EN");
    expect(lines).toContain("VERSION:2.0");
    expect(lines).toContain("CALSCALE:GREGORIAN");
    expect(lines).toContain("X-WR-CALNAME:Kyoto & Tokyo\\, Autumn\\; 2026");
    expect(lines).toContain("END:VCALENDAR");

    // 4 dated items exported, undated item skipped
    expect(lines.filter((l) => l === "BEGIN:VEVENT")).toHaveLength(4);
    expect(lines).not.toContain("UID:55555555-5555-4555-8555-555555555555@fieldnotes");

    // Timed activity: 90 min duration -> 22:00Z to 23:30Z
    expect(lines).toContain("UID:11111111-1111-4111-8111-111111111111@fieldnotes");
    expect(lines).toContain("DTSTART:20261114T220000Z");
    expect(lines).toContain("DTEND:20261114T233000Z");
    expect(lines).toContain("LOCATION:Fushimi Inari Taisha\\, Kyoto");
    const actDesc = lines.find((l) => l.startsWith("DESCRIPTION:Bring comfortable shoes"));
    expect(actDesc).toContain("Arrive early\\; beat crowds.");
    expect(actDesc).toContain("Day note — Arrival & shrines: Keep JR Pass handy");

    // Flight: exact departure UTC -> exact arrival UTC (2026-11-16T06:45:00Z)
    expect(lines).toContain("UID:22222222-2222-4222-8222-222222222222@fieldnotes");
    expect(lines).toContain("DTSTART:20261115T193000Z");
    expect(lines).toContain("DTEND:20261116T064500Z");
    expect(lines).toContain("LOCATION:SFO -> HND");
    const fltDesc = lines.find((l) => l.startsWith("DESCRIPTION:Flight: ANA NH7"));
    expect(fltDesc).toContain("Route: SFO 2026-11-15 11:30 America/Los_Angeles -> HND 2026-11-16 15:45 Asia/Tokyo");
    expect(fltDesc).toContain("Confirmation ABC123");

    // Unscheduled dated activity -> all-day single day
    expect(lines).toContain("UID:33333333-3333-4333-8333-333333333333@fieldnotes");
    expect(lines).toContain("DTSTART;VALUE=DATE:20261116");
    expect(lines).toContain("DTEND;VALUE=DATE:20261117");

    // Untimed 3-night lodging -> all-day spanning 3 nights (Nov 15 .. Nov 18)
    expect(lines).toContain("UID:44444444-4444-4444-8444-444444444444@fieldnotes");
    expect(lines).toContain("DTSTART;VALUE=DATE:20261115");
    expect(lines).toContain("DTEND;VALUE=DATE:20261118");
  });

  it("defaults timed items with no durationMinutes to 60 minutes and filters single-day export including continuing lodging", () => {
    const day1Activity = makeItem({
      id: "day1-act",
      timelineDate: "2026-11-15",
      sortInstant: "2026-11-15T01:00:00.000Z",
      durationMinutes: null,
    });
    const day2Activity = makeItem({
      id: "day2-act",
      title: "Arashiyama Bamboo Grove",
      timelineDate: "2026-11-16",
      sortInstant: "2026-11-16T01:00:00.000Z",
      durationMinutes: null,
    });
    const multiNightHotel = makeItem({
      id: "hotel-stay",
      type: "lodging",
      title: "Park Hyatt Kyoto",
      timelineDate: "2026-11-15",
      sortInstant: null,
      durationMinutes: 4320, // covers Nov 15, 16, 17
    });

    const day2Ics = buildTripIcs(
      sampleTrip,
      [day1Activity, day2Activity, multiNightHotel],
      { "2026-11-16": { title: "West Kyoto", note: "Walk along the river" } },
      { day: "2026-11-16" },
    );

    const lines = unfoldIcs(day2Ics);
    expect(lines.filter((l) => l === "BEGIN:VEVENT")).toHaveLength(2);
    expect(lines).not.toContain("UID:day1-act@fieldnotes");
    expect(lines).toContain("UID:day2-act@fieldnotes");
    expect(lines).toContain("UID:hotel-stay@fieldnotes");
    // Default 60 min duration: 01:00Z -> 02:00Z
    expect(lines).toContain("DTSTART:20261116T010000Z");
    expect(lines).toContain("DTEND:20261116T020000Z");
    expect(lines.some((l) => l.includes("West Kyoto: Walk along the river"))).toBe(true);
  });
});

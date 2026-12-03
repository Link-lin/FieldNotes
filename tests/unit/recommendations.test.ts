import { describe, expect, it } from "vitest";
import type { PlanItemDTO, TripIdeaDTO } from "@/shared/dto";
import { formatCleanRecommendations, isPrivateGmailLink, sanitizePublicLinks } from "@/shared/recommendations";

function makePlanItem(over: Partial<PlanItemDTO> = {}): PlanItemDTO {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    version: 1,
    type: "activity",
    title: "Fushimi Inari Shrine",
    source: "manual",
    reviewedAt: null,
    location: "68 Fukakusa Yabunouchicho, Kyoto",
    notes: "PRIVATE_NOTE_PASSPORT_12345",
    links: [
      { label: "Official site", url: "https://inari.jp/en/" },
      { label: "Gmail receipt", url: "https://mail.google.com/mail/#all/18f123abc" },
    ],
    mapUrl: "https://www.openstreetmap.org/?mlat=34.96714&mlon=135.77267",
    mapProvider: "OpenStreetMap",
    coordinates: { latitude: 34.96714, longitude: 135.77267, source: "map_link" },
    bookingStatus: "booked",
    bookingDueDate: null,
    bookingDueState: null,
    plannedPrice: { amount: "420.50", currency: "USD", label: "quote", source: "owner" },
    paidPrice: { amount: "419.99", currency: "USD", paidDate: "2026-09-12" },
    confirmationRef: "SECRET-PNR-998877",
    localDate: "2026-11-17",
    localTime: "07:30",
    timeZone: "Asia/Tokyo",
    timeDisambiguation: null,
    durationMinutes: 90,
    timelineDate: "2026-11-17",
    sortInstant: "2026-11-16T22:30:00.000Z",
    flightDetails: null,
    createdAt: "2026-09-01T00:00:00.000Z",
    updatedAt: "2026-09-01T00:00:00.000Z",
    ...over,
  };
}

function makeIdea(over: Partial<TripIdeaDTO> = {}): TripIdeaDTO {
  return {
    id: "22222222-2222-4222-8222-222222222222",
    type: "meal",
    title: "Nishiki Market",
    location: "Nakagyo Ward, Kyoto",
    notes: "PRIVATE_IDEA_NOTE_DO_NOT_LEAK",
    links: [
      { label: "Market guide", url: "https://www.kyoto-nishiki.or.jp/" },
      { label: "Private email", url: "https://mail.google.com/mail/u/0/#inbox/secret" },
    ],
    estimatedPrice: { amount: "47.25", currency: "USD" },
    source: "manual",
    starCount: 2,
    starredByMe: true,
    createdAt: "2026-09-01T00:00:00.000Z",
    updatedAt: "2026-09-01T00:00:00.000Z",
    ...over,
  };
}

describe("isPrivateGmailLink (DASH-9)", () => {
  it("detects mail.google.com and subdomains case-insensitively", () => {
    expect(isPrivateGmailLink("https://mail.google.com/mail/#all/18c123")).toBe(true);
    expect(isPrivateGmailLink("https://MAIL.GOOGLE.COM/mail/u/0/#inbox/xyz")).toBe(true);
    expect(isPrivateGmailLink("https://0.mail.google.com/mail/u/0/#inbox/xyz")).toBe(true);
    expect(isPrivateGmailLink("  https://mail.google.com  ")).toBe(true);
  });

  it("does not flag public websites, map URLs, or lookalike query params", () => {
    expect(isPrivateGmailLink("https://www.google.com/maps/place/Kyoto")).toBe(false);
    expect(isPrivateGmailLink("https://maps.google.com/?q=35.01,135.76")).toBe(false);
    expect(isPrivateGmailLink("https://example.com/?ref=mail.google.com")).toBe(false);
    expect(isPrivateGmailLink("not a url")).toBe(false);
    expect(isPrivateGmailLink("")).toBe(false);
  });
});

describe("sanitizePublicLinks (DASH-9)", () => {
  it("drops Gmail links and invalid/unsafe URLs while deduplicating and appending mapUrl", () => {
    const out = sanitizePublicLinks(
      [
        { label: "Gmail", url: "https://mail.google.com/mail/#all/abc" },
        { label: "Sub Gmail", url: "https://0.mail.google.com/mail/u/1/#all/def" },
        { label: "XSS", url: "javascript:alert(1)" },
        { label: "Creds", url: "https://user:pass@example.com/secret" },
        { label: "Hotel", url: "https://hotel.example.com/kyoto" },
        { label: "Hotel Dup", url: "https://hotel.example.com/kyoto" },
      ],
      "https://www.google.com/maps/search/?api=1&query=35.0116,135.7681",
    );

    expect(out).toEqual([
      { label: "Hotel", url: "https://hotel.example.com/kyoto" },
      { label: "Google Maps", url: "https://www.google.com/maps/search/?api=1&query=35.0116,135.7681" },
    ]);
  });

  it("never appends a private Gmail mapUrl and skips mapUrl when includeMapUrlAsLink is false", () => {
    expect(
      sanitizePublicLinks([{ label: "Site", url: "https://example.com" }], "https://mail.google.com/mail/#all/abc"),
    ).toEqual([{ label: "Site", url: "https://example.com" }]);

    expect(
      sanitizePublicLinks([{ label: "Site", url: "https://example.com" }], "https://maps.apple.com/?q=Kyoto", {
        includeMapUrlAsLink: false,
      }),
    ).toEqual([{ label: "Site", url: "https://example.com" }]);
  });

  it("respects the 20-link cap and avoids duplicating an existing mapUrl", () => {
    const many = Array.from({ length: 22 }, (_, i) => ({
      label: `Link ${i}`,
      url: `https://example.com/p/${i}`,
    }));
    const capped = sanitizePublicLinks(many, "https://maps.apple.com/?q=Kyoto");
    expect(capped).toHaveLength(20);

    const noDup = sanitizePublicLinks(
      [{ label: "Pin", url: "https://maps.apple.com/?q=Kyoto" }],
      "https://maps.apple.com/?q=Kyoto",
    );
    expect(noDup).toHaveLength(1);
  });
});

describe("formatCleanRecommendations (DASH-9)", () => {
  it("groups non-flight items by category, appends unduplicated ideas, and leaks zero private data", () => {
    const flightItem = makePlanItem({
      id: "f1",
      type: "flight",
      title: "SFO to KIX United 35",
      location: "Kansai International Airport",
      notes: "FLIGHT_SECRET_NOTE",
      confirmationRef: "FLIGHT-PNR-111",
      flightDetails: {
        plannedDepartureDate: null,
        airline: "United",
        flightNumber: "UA 35",
        departure: {
          airportCode: "SFO",
          localDateTime: "2026-11-15T11:15",
          timeZone: "America/Los_Angeles",
          timeDisambiguation: null,
        },
        arrival: {
          airportCode: "KIX",
          localDateTime: "2026-11-16T15:30",
          timeZone: "Asia/Tokyo",
          timeDisambiguation: null,
        },
      },
    });

    const lodging = makePlanItem({
      id: "l1",
      type: "lodging",
      title: "Ace Hotel Kyoto",
      location: "Nakagyo Ward, Kyoto",
      notes: "CHECKIN_SECRET_CODE",
      confirmationRef: "HOTEL-REF-456",
      plannedPrice: { amount: "950.00", currency: "USD", label: "quote", source: "owner" },
      paidPrice: { amount: "950.00", currency: "USD", paidDate: "2026-09-10" },
      links: [
        { label: "Booking email", url: "https://mail.google.com/mail/#all/hotel999" },
        { label: "Hotel site", url: "https://acehotel.com/kyoto/" },
      ],
      mapUrl: "https://maps.apple.com/?ll=35.0088,135.7598",
      localDate: "2026-11-16",
      localTime: "15:00",
    });

    const activity = makePlanItem();
    const activityDup = makePlanItem({ id: "a2", title: "  fushimi inari   shrine " });
    const meal = makePlanItem({
      id: "m1",
      type: "meal",
      title: "Gion Karyo",
      location: "Gion, Kyoto",
      links: [],
      mapUrl: null,
      bookingStatus: "needs_booking",
      bookingDueDate: "2026-10-05",
    });
    const transport = makePlanItem({
      id: "t1",
      type: "transport",
      title: "Haruka Express",
      location: "Kyoto Station",
      links: [],
      mapUrl: null,
    });
    const other = makePlanItem({
      id: "o1",
      type: "other",
      title: "Pocket Wi-Fi Counter",
      location: null,
      links: [],
      mapUrl: null,
    });

    const duplicateIdea = makeIdea({ id: "i1", type: "meal", title: "gion karyo" });
    const uniqueIdea = makeIdea({ id: "i2", type: "meal", title: "Nishiki Market" });

    const sheet = formatCleanRecommendations(
      { title: "Autumn in Kyoto", destination: "Kyoto, Japan" },
      [flightItem, lodging, activity, activityDup, meal, transport, other],
      [duplicateIdea, uniqueIdea],
    );

    expect(sheet).toContain("# Autumn in Kyoto — Recommendations");
    expect(sheet).toContain("Destination: Kyoto, Japan");
    expect(sheet).toContain("## Stays\n- **Ace Hotel Kyoto** — Nakagyo Ward, Kyoto");
    expect(sheet).toContain("[Hotel site](https://acehotel.com/kyoto/)");
    expect(sheet).toContain("[Apple Maps](https://maps.apple.com/?ll=35.0088,135.7598)");
    expect(sheet).toContain("## Food & drink\n- **Gion Karyo** — Gion, Kyoto");
    expect(sheet).toContain("## Activities\n- **Fushimi Inari Shrine** — 68 Fukakusa Yabunouchicho, Kyoto");
    expect(sheet).toContain("## Getting around\n- **Haruka Express** — Kyoto Station");
    expect(sheet).toContain("## Other\n- **Pocket Wi-Fi Counter**");
    expect(sheet).toContain("## More ideas\n- **Nishiki Market** — Nakagyo Ward, Kyoto");
    expect(sheet).toContain("[Market guide](https://www.kyoto-nishiki.or.jp/)");

    // Deduplication assertions
    expect(sheet.match(/Fushimi Inari Shrine/gi)).toHaveLength(1);
    expect(sheet.match(/Gion Karyo/gi)).toHaveLength(1);

    // Strict privacy assertions: zero flights, dates, times, prices, paid spend, booking states, refs, notes, Gmail links
    const forbidden = [
      "SFO to KIX",
      "United",
      "UA 35",
      "Kansai International Airport",
      "2026-11-15",
      "2026-11-16",
      "2026-11-17",
      "2026-10-05",
      "2026-09-10",
      "2026-09-12",
      "15:00",
      "07:30",
      "420.50",
      "419.99",
      "950",
      "47.25",
      "USD",
      "booked",
      "needs_booking",
      "SECRET-PNR",
      "HOTEL-REF",
      "FLIGHT-PNR",
      "PRIVATE_NOTE",
      "CHECKIN_SECRET",
      "PRIVATE_IDEA_NOTE",
      "mail.google.com",
    ];
    for (const secret of forbidden) {
      expect(sheet).not.toContain(secret);
    }
  });

  it("handles empty place lists cleanly", () => {
    const sheet = formatCleanRecommendations({ title: "Blank Trip", destination: "Oslo" }, [], []);
    expect(sheet).toBe("# Blank Trip — Recommendations\nDestination: Oslo\n\nNo places saved yet.\n");
  });
});

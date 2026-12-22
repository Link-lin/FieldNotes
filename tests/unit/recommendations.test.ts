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
    outcome: null,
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
  it("detects mail.google.com, subdomains, and trailing-dot FQDNs case-insensitively", () => {
    expect(isPrivateGmailLink("https://mail.google.com/mail/#all/18c123")).toBe(true);
    expect(isPrivateGmailLink("https://MAIL.GOOGLE.COM/mail/u/0/#inbox/xyz")).toBe(true);
    expect(isPrivateGmailLink("https://0.mail.google.com/mail/u/0/#inbox/xyz")).toBe(true);
    expect(isPrivateGmailLink("https://mail.google.com./mail/#all/dot")).toBe(true);
    expect(isPrivateGmailLink("https://MAIL.GOOGLE.COM.:443/mail/u/0/#inbox/dot")).toBe(true);
    expect(isPrivateGmailLink("https://0.mail.google.com./mail/u/0/#inbox/dot")).toBe(true);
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
  it("keeps only recognized public map links, dropping Gmail, non-map web links, and unsafe URLs", () => {
    const out = sanitizePublicLinks(
      [
        { label: "Gmail", url: "https://mail.google.com/mail/#all/abc" },
        { label: "Trailing Dot Gmail", url: "https://mail.google.com./mail/#all/dot" },
        { label: "Sub Gmail", url: "https://0.mail.google.com/mail/u/1/#all/def" },
        { label: "Policy PDF", url: "https://example.com/policies/test-policy.pdf" },
        { label: "Hotel", url: "https://hotel.example.com/kyoto" },
        { label: "XSS", url: "javascript:alert(1)" },
        { label: "Creds", url: "https://user:pass@maps.apple.com/?q=Kyoto" },
        { label: "OSM Pin", url: "https://www.openstreetmap.org/?mlat=35.0123&mlon=135.6677" },
        { label: "OSM Dup", url: "https://www.openstreetmap.org/?mlat=35.0123&mlon=135.6677" },
      ],
      "https://www.google.com/maps/search/?api=1&query=35.0116,135.7681",
    );

    expect(out).toEqual([
      { label: "OSM Pin", url: "https://www.openstreetmap.org/?mlat=35.0123&mlon=135.6677" },
      { label: "Google Maps", url: "https://www.google.com/maps/search/?api=1&query=35.0116,135.7681" },
    ]);
  });

  it("never appends a Gmail or non-map mapUrl and skips mapUrl when includeMapUrlAsLink is false", () => {
    expect(
      sanitizePublicLinks(
        [{ label: "Apple", url: "https://maps.apple.com/?q=Kyoto" }],
        "https://mail.google.com/mail/#all/abc",
      ),
    ).toEqual([{ label: "Apple", url: "https://maps.apple.com/?q=Kyoto" }]);

    expect(
      sanitizePublicLinks(
        [{ label: "Apple", url: "https://maps.apple.com/?q=Kyoto" }],
        "https://example.com/policies/test-policy.pdf",
      ),
    ).toEqual([{ label: "Apple", url: "https://maps.apple.com/?q=Kyoto" }]);

    expect(
      sanitizePublicLinks(
        [{ label: "Apple", url: "https://maps.apple.com/?q=Kyoto" }],
        "https://www.openstreetmap.org/?mlat=35&mlon=135",
        {
          includeMapUrlAsLink: false,
        },
      ),
    ).toEqual([{ label: "Apple", url: "https://maps.apple.com/?q=Kyoto" }]);
  });

  it("respects the 20-link cap and avoids duplicating an existing mapUrl", () => {
    const many = Array.from({ length: 22 }, (_, i) => ({
      label: `Pin ${i}`,
      url: `https://maps.apple.com/?q=Place${i}`,
    }));
    const capped = sanitizePublicLinks(many, "https://www.openstreetmap.org/?mlat=35&mlon=135");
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

    const duplicateIdea = makeIdea({ id: "i1", type: "meal", title: "gion karyo", starCount: 5 });
    const nishikiIdea = makeIdea({
      id: "i2",
      type: "meal",
      title: "Nishiki Market",
      starCount: 1,
      links: [
        { label: "Market guide", url: "https://www.kyoto-nishiki.or.jp/" },
        { label: "Policy PDF", url: "https://example.com/policies/test-policy.pdf" },
        { label: "Private email", url: "https://mail.google.com./mail/u/0/#inbox/secret" },
        { label: "Apple Maps", url: "https://maps.apple.com/?q=Nishiki+Market" },
      ],
    });
    const topStarIdea = makeIdea({
      id: "i3",
      type: "activity",
      title: "Philosopher's Path",
      location: "Sakyo Ward, Kyoto",
      starCount: 4,
      links: [],
    });
    const tieStarIdea = makeIdea({
      id: "i4",
      type: "activity",
      title: "Kamo River Walk",
      location: "Kyoto",
      starCount: 1,
      links: [],
    });

    const sheet = formatCleanRecommendations(
      { title: "Autumn in Kyoto", destination: "Kyoto, Japan" },
      [flightItem, lodging, activity, activityDup, meal, transport, other],
      [duplicateIdea, nishikiIdea, topStarIdea, tieStarIdea],
    );

    expect(sheet).toContain("# Autumn in Kyoto — Recommendations");
    expect(sheet).toContain("Destination: Kyoto, Japan");
    expect(sheet).toContain("## Stays\n- **Ace Hotel Kyoto** — Nakagyo Ward, Kyoto");
    expect(sheet).toContain("[Apple Maps](https://maps.apple.com/?ll=35.0088,135.7598)");
    expect(sheet).toContain("## Food & drink\n- **Gion Karyo** — Gion, Kyoto");
    expect(sheet).toContain("## Activities\n- **Fushimi Inari Shrine** — 68 Fukakusa Yabunouchicho, Kyoto");
    expect(sheet).toContain("## Getting around\n- **Haruka Express** — Kyoto Station");
    expect(sheet).toContain("## Other\n- **Pocket Wi-Fi Counter**");
    expect(sheet).toContain("## More ideas\n- **Philosopher's Path** — Sakyo Ward, Kyoto");
    expect(sheet).toContain("[Apple Maps](https://maps.apple.com/?q=Nishiki+Market)");

    // More ideas ordered by starCount DESC, preserving tie order
    const philoIdx = sheet.indexOf("Philosopher's Path");
    const nishikiIdx = sheet.indexOf("Nishiki Market");
    const kamoIdx = sheet.indexOf("Kamo River Walk");
    expect(philoIdx).toBeGreaterThan(-1);
    expect(philoIdx).toBeLessThan(nishikiIdx);
    expect(nishikiIdx).toBeLessThan(kamoIdx);

    // Deduplication assertions
    expect(sheet.match(/Fushimi Inari Shrine/gi)).toHaveLength(1);
    expect(sheet.match(/Gion Karyo/gi)).toHaveLength(1);

    // Strict privacy assertions: zero flights, dates, times, prices, paid spend, booking states, refs, notes, non-map web links, Gmail links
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
      "Policy PDF",
      "example.com",
      "acehotel.com",
      "kyoto-nishiki.or.jp",
      "inari.jp",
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

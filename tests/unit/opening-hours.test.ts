import { describe, expect, it } from "vitest";
import { listedDays } from "@/server/modules/places/hours.rules";
import type { PlanItemDTO } from "@/shared/dto";
import {
  dayHoursText,
  eventHours,
  hoursNote,
  hoursPlace,
  hoursSentence,
  hoursText,
  listedDates,
  listingFor,
  placeMark,
  type OpeningHoursDTO,
} from "@/shared/opening-hours";
import { computeTripSanityChecks } from "@/shared/trip-insights";

/** January 2027: the 8th is a Friday, the 11th a Monday. */
const [FRI, SAT, SUN, MON, TUE] = ["2027-01-08", "2027-01-09", "2027-01-10", "2027-01-11", "2027-01-12"];
const WEEK = [FRI, SAT, SUN, MON, TUE];
const US = { countryCode: "us", state: "Hawaii" };
const days = (hours: string, dates: string[] = WEEK, where = US) => listedDays({ hours, ...where }, dates);
const said = (hours: string, date: string, time: string | null, length: number | null = null) => {
  const note = hoursNote({ days: days(hours) }, date, time, length);
  return note && hoursText(note);
};

describe("what a listing has against a time", () => {
  const split = "Mo-Fr 11:00-14:00,17:00-22:00; Sa 17:00-23:00; Su off";

  it("says each line of the table", () => {
    expect(said(split, SUN, "12:00")).toBe("Listed as closed that day");
    expect(said(split, SAT, "12:00")).toBe("Listed to open at 17:00");
    expect(said(split, MON, "15:00")).toBe("Listed as closed 14:00 to 17:00");
    expect(said("Mo-Su 09:00-15:00", MON, "15:00")).toBe("Listed as closed from 15:00");
    expect(said("Mo-Su 09:00-16:00", MON, "15:00", 75)).toBe("Listed to close at 16:00");
  });

  it("says nothing while the place is listed as open for the whole visit", () => {
    expect(said(split, MON, "11:00", 180)).toBeNull();
    expect(said(split, MON, "17:00")).toBeNull();
    expect(said("24/7", MON, "03:00", 600)).toBeNull();
  });

  it("counts closing early only from a quarter of an hour, and only with a length someone set", () => {
    expect(said("Mo-Su 09:00-16:00", MON, "15:00", 74)).toBeNull();
    expect(said("Mo-Su 09:00-16:00", MON, "15:00", null)).toBeNull();
  });

  it("without a time, speaks only of a day without hours", () => {
    expect(said(split, SUN, null)).toBe("Listed as closed that day");
    expect(said(split, SAT, null)).toBeNull();
  });

  it("gives hours past midnight to the day they start on", () => {
    const late = "Fr-Sa 18:00-02:00";
    const listed = days(late);
    expect(dayHoursText(listed[FRI]!)).toBe("18:00 to 02:00");
    expect(dayHoursText(listed[SUN]!)).toBe("closed");
    expect(said(late, SAT, "01:00")).toBeNull();
    expect(said(late, SUN, "01:00")).toBeNull();
    expect(said(late, SUN, "03:00")).toBe("Listed as closed that day");
    expect(said(late, SUN, null)).toBe("Listed as closed that day");
    expect(said(late, SAT, "12:00")).toBe("Listed to open at 18:00");
    expect(said(late, FRI, "23:00", 240)).toBe("Listed to close at 02:00");
    expect(said("Fr 18:00-24:00; Sa 00:00-03:00", FRI, "23:00", 180)).toBeNull();
  });

  it("says nothing in the small hours when the night before is unknown", () => {
    const late = "Fr-Sa 18:00-02:00";
    expect(hoursNote({ days: days(late, [SAT]) }, SAT, "00:30", null)).toBeNull();
    const unread = "Mo-Th 10:00-12:00; Fr by appointment; Sa 18:00-24:00";
    expect(said(unread, SAT, "00:30")).toBeNull();
    expect(said(unread, SAT, "06:00")).toBe("Listed to open at 18:00");
    expect(said(unread, SAT, null)).toBeNull();
  });

  it("knows an opening with no closing, and never calls the place closed after it", () => {
    expect(said("10:00+", MON, "09:00")).toBe("Listed to open at 10:00");
    expect(said("10:00+", MON, "23:00", 240)).toBeNull();
    expect(dayHoursText(days("10:00+")[MON]!)).toBe("from 10:00");
    expect(said("Mo 10:00-12:00+", MON, "11:00", 300)).toBeNull();
  });

  it("is silent where it cannot tell", () => {
    for (const hours of [
      "by appointment",
      '"call ahead"',
      "sunrise-sunset",
      "Mo-Fr 09:00-17:00; Sa 09:00-sunset",
      "06:00-dusk",
      "ring the bell",
      "",
    ])
      expect(days(hours), hours).toEqual({});
    // Only the day that is by appointment is unknown.
    expect(Object.keys(days("Mo-Fr 09:00-17:00; Sa by appointment"))).toEqual([FRI, SUN, MON, TUE]);
  });

  it("counts public holidays where the listing names them, if it knows the country", () => {
    const christmas = "2026-12-25";
    const shut = "Mo-Su 11:00-21:00; PH off";
    expect(days(shut, [christmas])[christmas]).toEqual([]);
    expect(days("Mo-Su 11:00-21:00", [christmas])[christmas]).toHaveLength(1);
    expect(days(shut, [christmas], { countryCode: null as never, state: null as never })).toEqual({});
  });

  it("reads the same whatever this machine's clocks do that night", () => {
    // The clocks skip 02:00 on 14 March 2027 where the tests run (America/New_York).
    expect(dayHoursText(days("01:00-03:00", ["2027-03-14"])["2027-03-14"]!)).toBe("01:00 to 03:00");
    expect(dayHoursText(days("24/7", ["2027-03-14"])["2027-03-14"]!)).toBe("open 24 hours");
  });
});

const PIN = { latitude: 22.2066, longitude: -159.4977, source: "lookup" as const };
const meal = (over: Partial<PlanItemDTO> = {}) =>
  ({
    id: "dinner",
    type: "meal",
    title: "Dinner",
    outcome: null,
    location: "Hanalei Dolphin, Hanalei",
    coordinates: PIN,
    localDate: MON,
    localTime: "14:00",
    timelineDate: MON,
    sortInstant: "2027-01-12T00:00:00.000Z",
    durationMinutes: null,
    createdAt: "2026-01-01T00:00:00Z",
    ...over,
  }) as PlanItemDTO;
const listings = (item = meal(), hours = "17:00-21:00"): OpeningHoursDTO => ({
  [item.id]: { place: hoursPlace(item)!.key, url: "https://www.openstreetmap.org/node/1", days: days(hours) },
});

describe("the events whose hours matter", () => {
  it("are meals and activities still to come with a pin, a place name and a date", () => {
    expect(hoursPlace(meal())).toMatchObject({ name: "Hanalei Dolphin" });
    for (const over of [
      { type: "lodging" },
      { type: "other" },
      { outcome: "done" },
      { outcome: "skipped" },
      { coordinates: null },
      { location: null },
      { localDate: null },
    ] as Partial<PlanItemDTO>[])
      expect(hoursPlace(meal(over)), JSON.stringify(over)).toBeNull();
  });

  it("are not looked up by a street address, nor by their title", () => {
    expect(hoursPlace(meal({ title: "Lunch with Mei", location: "4428 Rice St, Līhuʻe" }))).toBeNull();
  });

  it("lose their listing once renamed or moved to another pin", () => {
    const list = listings();
    expect(listingFor(list, meal())).not.toBeNull();
    expect(listingFor(list, meal({ location: "hanalei dolphin" }))).not.toBeNull();
    expect(listingFor(list, meal({ location: "Tahiti Nui" }))).toBeNull();
    expect(listingFor(list, meal({ coordinates: { ...PIN, latitude: 22.21 } }))).toBeNull();
  });

  it("are listed with the day before the first, whose night may run into it", () => {
    const span = { startDate: MON, endDate: TUE };
    expect(listedDates(span, FRI)[0]).toBe(SUN);
    expect(listedDates(span, TUE)).toEqual([MON, TUE, "2027-01-13"]);
    const year = listedDates({ startDate: MON, endDate: "2028-01-11" }, FRI);
    expect([year.length, year.at(-1)]).toEqual([62, "2027-03-12"]);
  });

  it("can be asked about another date and time than their own", () => {
    const at = eventHours(listings(), meal(), { date: TUE, time: "22:00" });
    expect(hoursSentence(at!.name, at!.note)).toBe("Hanalei Dolphin is listed as closed from 21:00.");
    expect(eventHours(listings(), meal(), { date: TUE, time: "18:00" })).toBeNull();
  });
});

describe("the check for a closed place", () => {
  const trip = { startDate: FRI, endDate: TUE };
  const checks = (item: PlanItemDTO, hours?: string, today = MON, nowMs = Date.parse("2027-01-11T18:00:00Z")) =>
    computeTripSanityChecks(trip, [item], { listed: { hours: listings(item, hours), today, nowMs } }).filter(
      (w) => w.kind === "closed",
    );

  it("names the place, what is listed, and is asked again once the event moves", () => {
    const [check] = checks(meal());
    expect(check).toMatchObject({
      id: `closed:${MON}:14:00:dinner:${placeMark(hoursPlace(meal())!.key)}`,
      title: "Hanalei Dolphin looks closed at 14:00",
      detail: "OpenStreetMap lists 17:00 to 21:00 on Mon 11 Jan. That can be out of date, so check with the place.",
      listed: { name: "Hanalei Dolphin", note: { kind: "opens", at: 17 * 60 } },
      itemIds: ["dinner"],
    });
    expect(checks(meal({ localTime: "15:00" }))[0]!.id).not.toBe(check!.id);
    const elsewhere = checks(meal({ location: "Tahiti Nui" }))[0]!.id;
    expect(elsewhere).not.toBe(check!.id);
    expect(elsewhere).toMatch(/^[\w:-]+$/);
  });

  it("says a day without hours, and a place that closes during the visit, in their own words", () => {
    const untimed = meal({ localTime: null, sortInstant: null });
    expect(checks(untimed, "Mo off")[0]).toMatchObject({
      title: "Hanalei Dolphin looks closed on Mon 11 Jan",
      detail: expect.stringContaining("OpenStreetMap lists it as closed on Mon 11 Jan."),
    });
    expect(checks(meal({ durationMinutes: 90 }), "09:00-15:00")[0]!.title).toBe(
      "Hanalei Dolphin is listed to close at 15:00",
    );
  });

  it("is not about what has started or passed", () => {
    expect(checks(meal(), undefined, TUE)).toEqual([]);
    expect(checks(meal(), undefined, MON, Date.parse("2027-01-12T01:00:00.000Z"))).toEqual([]);
  });
});

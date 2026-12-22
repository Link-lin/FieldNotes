import { describe, expect, it } from "vitest";
import type { PlanItemDTO, TripIdeaDTO } from "@/shared/dto";
import {
  buildLiveDay,
  delayChanges,
  departurePoint,
  leaveBy,
  estimateTravelMinutes,
  freeMinutes,
  ideasThatFit,
  minutesLeft,
  minutesUntil,
  nextStartTime,
  openSlots,
  planDelay,
  replanStep,
  undoChanges,
  type ReplanChange,
} from "@/shared/live-day";

function makeItem(over: Partial<PlanItemDTO> = {}): PlanItemDTO {
  return {
    id: "item-1",
    version: 1,
    type: "activity",
    title: "Fushimi Inari",
    source: "manual",
    reviewedAt: null,
    outcome: null,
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

/** An event on 15 December in a trip whose clock is UTC, so `localTime` and the instant read the same. */
const at = (id: string, time: string, over: Partial<PlanItemDTO> = {}) =>
  makeItem({ id, title: id, localTime: time, sortInstant: `2026-12-15T${time}:00.000Z`, durationMinutes: 60, ...over });
const clock = (time: string) => Date.parse(`2026-12-15T${time}:00.000Z`);
const slotsAt = (items: PlanItemDTO[], time: string) => openSlots(buildLiveDay(items, "2026-12-15", clock(time)));

describe("buildLiveDay (TRIP-14, PLAN-11)", () => {
  const today = "2026-12-15";
  const nothing = { current: null, next: null, later: [], flexible: [], passed: [], openMinutes: null };

  it("is empty when nothing is scheduled today", () => {
    const otherDay = makeItem({ timelineDate: "2026-12-16" });
    expect(buildLiveDay([otherDay], today, Date.parse("2026-12-15T01:00:00.000Z"))).toEqual(nothing);
  });

  it("finds the active timed event (default 60m, explicit duration, or flight arrival)", () => {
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
    const dayAt = (instant: string) => ({
      nowMs: Date.parse(instant),
      day: buildLiveDay([morning, flight], today, Date.parse(instant)),
    });

    // During default 60m event (09:20 -> 40 min left)
    const during = dayAt("2026-12-15T00:20:00.000Z");
    expect(during.day.current?.item).toBe(morning);
    expect(minutesLeft(during.day.current!, during.nowMs)).toBe(40);

    // Between morning and flight (10:15 -> 45 min until flight)
    const between = dayAt("2026-12-15T01:15:00.000Z");
    expect(between.day.current).toBeNull();
    expect(between.day.next?.item).toBe(flight);
    expect(minutesUntil(between.day.next!, between.nowMs)).toBe(45);
    expect(between.day.openMinutes).toBe(45);

    // In-flight at 11:50 -> 45 min left until 12:35 arrival
    const flying = dayAt("2026-12-15T02:50:00.000Z");
    expect(flying.day.current?.item).toBe(flight);
    expect(minutesLeft(flying.day.current!, flying.nowMs)).toBe(45);

    // After all timed events end -> done
    expect(dayAt("2026-12-15T04:00:00.000Z").day).toEqual({ ...nothing, passed: [morning, flight] });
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
    const nowMs = Date.parse("2026-12-15T08:30:00.000Z"); // 17:30, after the 15:00-16:00 check-in

    const day = buildLiveDay([hotel, dinner], today, nowMs);
    expect(day.current).toBeNull();
    expect(day.next?.item).toBe(dinner);
    expect(minutesUntil(day.next!, nowMs)).toBe(90);
  });

  it("keeps untimed items aside as flexible", () => {
    const untimed = makeItem({ id: "u1", localTime: null, sortInstant: null });
    expect(buildLiveDay([untimed], today, Date.parse("2026-12-15T05:00:00.000Z"))).toEqual({
      ...nothing,
      flexible: [untimed],
    });
  });

  it("never offers a done or skipped event as now or next", () => {
    const done = at("done", "14:00", { outcome: "done" });
    const skipped = at("skipped", "16:00", { outcome: "skipped" });
    const after = at("after", "18:00");
    const day = buildLiveDay([done, skipped, after], today, clock("14:30"));
    expect(day.current).toBeNull();
    expect(day.next?.item).toBe(after);
    expect(day.passed).toEqual([done, skipped]);
  });
});

describe("planDelay (PLAN-11)", () => {
  const summary = (plan: ReturnType<typeof planDelay>) => ({
    moves: plan.moves.map((m) => `${m.item.id} ${m.from}→${m.to}`),
    held: plan.held.map((i) => i.id),
    clashes: plan.clashes.map((c) => [c.item.id, c.lateByMinutes, c.because?.id ?? null]),
    overflow: plan.overflow.map((i) => i.id),
  });
  const booked = { bookingStatus: "booked" as const };

  it("lets free time absorb the delay", () => {
    const items = [at("beach", "14:00"), at("dinner", "17:00")];
    expect(summary(planDelay(slotsAt(items, "14:30"), 30, clock("14:30")))).toEqual({
      moves: [],
      held: [],
      clashes: [],
      overflow: [],
    });
  });

  it("ripples down events that follow each other", () => {
    const items = [at("a", "16:00"), at("b", "17:00"), at("c", "20:00")];
    const plan = planDelay(slotsAt(items, "15:00"), 30, clock("15:00"));
    expect(summary(plan).moves).toEqual(["a 16:00→16:30", "b 17:00→17:30"]);
  });

  it("keeps a booked event and names the movable one that runs into it", () => {
    const items = [at("now", "14:00"), at("beach", "16:00"), at("dolphin", "17:00", booked)];
    const plan = planDelay(slotsAt(items, "14:30"), 75, clock("14:30"));
    expect(summary(plan)).toEqual({
      moves: ["beach 16:00→16:30"],
      held: [],
      clashes: [["dolphin", 30, "beach"]],
      overflow: [],
    });
  });

  it("offers to skip the next event when the day has not reached it, and then finds the way clear", () => {
    const items = [at("beach", "16:00"), at("dolphin", "17:00", booked)];
    const slots = slotsAt(items, "15:00");
    expect(summary(planDelay(slots, 30, clock("15:00"))).clashes).toEqual([["dolphin", 30, "beach"]]);
    expect(summary(planDelay(slots, 30, clock("15:00"), { skip: "beach" }))).toEqual({
      moves: [],
      held: ["dolphin"],
      clashes: [],
      overflow: [],
    });
  });

  it("never offers to skip what is already under way", () => {
    const items = [at("now", "14:00"), at("dolphin", "15:00", booked)];
    const plan = planDelay(slotsAt(items, "14:30"), 15, clock("14:30"));
    expect(summary(plan).clashes).toEqual([["dolphin", 15, null]]);
  });

  it("never moves a flight", () => {
    const items = [at("now", "14:00"), at("flight", "15:00", { type: "flight" })];
    const plan = planDelay(slotsAt(items, "14:30"), 60, clock("14:30"));
    expect(plan.moves).toEqual([]);
    expect(summary(plan).clashes).toEqual([["flight", 60, null]]);
  });

  it("ignores lodging, which neither moves nor blocks", () => {
    const stay = at("stay", "15:00", { type: "lodging" });
    const items = [at("now", "14:00"), stay, at("dinner", "16:00")];
    const plan = planDelay(slotsAt(items, "14:30"), 75, clock("14:30"));
    expect(summary(plan).moves).toEqual(["dinner 16:00→16:30"]);
    expect(plan.clashes).toEqual([]);
  });

  it("reports what would slip past midnight", () => {
    const items = [at("market", "23:00")];
    const plan = planDelay(slotsAt(items, "22:00"), 60, clock("22:00"));
    expect(summary(plan)).toEqual({ moves: [], held: [], clashes: [], overflow: ["market"] });
  });

  it("turns moves into changes that say what was seen", () => {
    const items = [at("a", "16:00", { version: 7 })];
    expect(delayChanges(planDelay(slotsAt(items, "15:00"), 30, clock("15:00")))).toEqual([
      { id: "a", expected: { localDate: "2026-12-15", localTime: "16:00", outcome: null }, localTime: "16:30" },
    ]);
  });
});

describe("replanStep (PLAN-11)", () => {
  const seen = { localDate: "2026-12-15", localTime: "16:00", outcome: null };
  const current = { ...seen, timeDisambiguation: null };
  const move: ReplanChange = { id: "a", expected: seen, localTime: "16:30" };

  it("applies a change while the event is as the person saw it", () => {
    expect(replanStep(current, move)).toEqual({ moves: true, marks: false, conflict: false });
  });

  it("has nothing left to do once the event has what was asked", () => {
    expect(replanStep({ ...current, localTime: "16:30" }, move)).toEqual({
      moves: false,
      marks: false,
      conflict: false,
    });
  });

  it("conflicts when someone else set another time", () => {
    expect(replanStep({ ...current, localTime: "19:30" }, move).conflict).toBe(true);
  });

  it("does not let a move undo a skip the person had not seen", () => {
    expect(replanStep({ ...current, outcome: "skipped" }, move).conflict).toBe(true);
  });

  it("lets a skip through after someone else moved the event", () => {
    const skip: ReplanChange = { id: "a", expected: seen, outcome: "skipped" };
    expect(replanStep({ ...current, localTime: "19:30" }, skip)).toEqual({
      moves: false,
      marks: true,
      conflict: false,
    });
  });
});

describe("undoChanges (PLAN-11)", () => {
  it("puts back only what the replan changed, expecting what it left", () => {
    const moved = at("moved", "16:00");
    const skipped = at("skipped", "17:00");
    const flight = at("flight", "18:00", { type: "flight" });
    const untouched = at("untouched", "19:00");
    const saved = [
      { ...moved, localTime: "16:30" },
      { ...skipped, outcome: "skipped" as const },
      { ...flight, outcome: "done" as const },
      untouched,
    ];
    const seen = { localDate: "2026-12-15", outcome: null };
    expect(undoChanges([moved, skipped, flight, untouched], saved)).toEqual([
      {
        id: "moved",
        expected: { ...seen, localTime: "16:30" },
        outcome: null,
        localDate: "2026-12-15",
        localTime: "16:00",
        timeDisambiguation: null,
      },
      { id: "skipped", expected: { ...seen, localTime: "17:00", outcome: "skipped" }, outcome: null },
      { id: "flight", expected: { outcome: "done" }, outcome: null },
    ]);
  });
});

describe("ideasThatFit (PLAN-11)", () => {
  const idea = (id: string, type: TripIdeaDTO["type"], starCount = 0): TripIdeaDTO => ({
    id,
    type,
    title: id,
    location: null,
    notes: null,
    links: [],
    estimatedPrice: null,
    source: "manual",
    starCount,
    starredByMe: false,
    createdAt: `2026-10-0${starCount + 1}T00:00:00.000Z`,
    updatedAt: "2026-10-01T00:00:00.000Z",
  });
  const ideas = [
    idea("museum", "activity"),
    idea("shave-ice", "meal", 2),
    idea("hotel", "lodging", 5),
    idea("opt-unsaved", "meal", 5),
    idea("shuttle", "transport", 1),
    idea("bakery", "meal", 3),
  ];

  it("offers what fits the open time, most starred first, without stays or unsaved ideas", () => {
    expect(ideasThatFit(ideas, 80).map((f) => [f.idea.id, f.minutes])).toEqual([
      ["bakery", 75],
      ["shave-ice", 75],
      ["shuttle", 30],
    ]);
    expect(ideasThatFit(ideas, 40).map((f) => f.idea.id)).toEqual(["shuttle"]);
  });

  it("offers any length when the rest of the day is open", () => {
    expect(ideasThatFit(ideas, null, 10).map((f) => f.idea.id)).toEqual(["bakery", "shave-ice", "shuttle", "museum"]);
  });
});

describe("freeMinutes", () => {
  it("counts up to the next event, else to midnight", () => {
    const empty = buildLiveDay([], "2026-12-15", Date.parse("2026-12-15T23:50:00.000Z"));
    expect(freeMinutes(empty, "23:50")).toBe(10);
    expect(freeMinutes({ ...empty, openMinutes: 45 }, "09:00")).toBe(45);
  });
});

describe("nextStartTime (PLAN-11)", () => {
  it("takes the next quarter hour that leaves ten minutes, and nothing past midnight", () => {
    expect(nextStartTime("14:40")).toBe("15:00");
    expect(nextStartTime("14:05")).toBe("14:15");
    expect(nextStartTime("14:06")).toBe("14:30");
    expect(nextStartTime("23:40")).toBeNull();
  });
});

describe("estimateTravelMinutes (PLAN-11)", () => {
  const place = (latitude: number, longitude: number) => ({
    coordinates: { latitude, longitude, source: "map_link" as const },
  });
  const from = place(21.98, -159.37);

  it("is unknown without both places and nothing for the same spot", () => {
    expect(estimateTravelMinutes(from, { coordinates: null })).toBeNull();
    expect(estimateTravelMinutes(from, from)).toBe(0);
  });

  it("walks short hops and drives longer ones, in steps of five minutes", () => {
    expect(estimateTravelMinutes(from, place(21.989, -159.37))).toBe(20); // about 1 km
    expect(estimateTravelMinutes(from, place(22.03, -159.37))).toBe(25); // about 5.6 km
    expect(estimateTravelMinutes(from, place(22.21, -159.5))).toBe(60); // about 29 km
  });
});

describe("the live day at its edges (TRIP-16)", () => {
  const today = "2026-12-15";

  it("keeps what runs past midnight until it ends, and nothing else from the day before", () => {
    const yesterday = { timelineDate: "2026-12-14", durationMinutes: 120 };
    const late = makeItem({ id: "bar", ...yesterday, sortInstant: "2026-12-14T23:00:00.000Z" });
    const early = makeItem({ id: "lunch", ...yesterday, sortInstant: "2026-12-14T12:00:00.000Z" });
    const day = buildLiveDay([late, early], today, Date.parse("2026-12-15T00:20:00.000Z"));
    expect(day.current?.item.id).toBe("bar");
    expect(day.passed).toEqual([]);
    expect(buildLiveDay([late, early], today, clock("02:00")).current).toBeNull();
  });

  it("counts a stay as its check-in, however many nights it covers", () => {
    const stay = at("Hotel", "15:00", { type: "lodging", durationMinutes: 2880 });
    expect(buildLiveDay([stay], today, clock("15:30")).current?.item.id).toBe("Hotel");
    expect(buildLiveDay([stay], today, clock("16:00")).current).toBeNull();
  });

  it("has the one that started last as current when two overlap", () => {
    const tour = at("tour", "10:00", { durationMinutes: 180 });
    const lunch = at("lunch", "11:00");
    const day = buildLiveDay([lunch, tour], today, clock("11:30"));
    expect(day.current?.item.id).toBe("lunch");
    expect(day.passed.map((i) => i.id)).toEqual(["tour"]);
  });

  const north = { latitude: 22.2, longitude: -159.5, source: "map_link" as const };
  const south = { latitude: 21.98, longitude: -159.37, source: "map_link" as const };

  it("leaves by the start minus the way there, routed where the map has it", () => {
    const from = at("beach", "09:00", { coordinates: north });
    const to = slotsAt([at("dinner", "19:00", { coordinates: south })], "12:00")[0]!;
    const estimated = leaveBy(to, from, clock("12:00"))!;
    expect(estimated).toMatchObject({ about: true, overdue: false });
    expect(estimated.atMs).toBe(to.startMs - estimateTravelMinutes(from, to.item)! * 60_000);
    expect(leaveBy(to, from, clock("12:00"), new Map([["beach->dinner", 25]]))).toEqual({
      atMs: clock("18:35"),
      about: false,
      overdue: false,
    });
    expect(leaveBy(to, from, clock("18:59"))).toMatchObject({ overdue: true });
  });

  it("says nothing about leaving without a place at both ends", () => {
    const to = slotsAt([at("dinner", "19:00")], "12:00")[0]!;
    expect(leaveBy(to, at("beach", "09:00", { coordinates: north }), clock("12:00"))).toBeNull();
    expect(leaveBy(to, null, clock("12:00"))).toBeNull();
  });

  it("comes from what is on, then the last place visited, then last night's stay", () => {
    const stay = at("stay", "15:00", { type: "lodging", coordinates: north, timelineDate: "2026-12-14" });
    const walked = at("walk", "08:00", { coordinates: south });
    const skipped = at("museum", "10:00", { coordinates: north, outcome: "skipped" });
    const items = [stay, walked, skipped];
    const from = (time: string) => departurePoint(buildLiveDay(items, today, clock(time)), items, "stay")?.id;
    expect(from("07:00")).toBe("stay");
    expect(from("08:30")).toBe("walk");
    expect(from("12:00")).toBe("walk");
  });
});

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { sql, type Kysely } from "kysely";
import * as m0017 from "../../db/migrations/0017_trip_day_notes";
import type { Actor } from "@/server/auth/actor";
import { resetRateLimits } from "@/server/core/rate-limit";
import { createItem } from "@/server/modules/items/items.service";
import { createTrip, getTripDetail, upsertDayNote } from "@/server/modules/trips/trips.service";
import { event, flight, grant, makeActor, NOW, reset, testDb, tripInput } from "./helpers";

const session = vi.hoisted(() => ({ actor: null as Actor | null }));
vi.mock("@/server/auth/session", async () => {
  const { HttpError } = await import("@/server/core/http/errors");
  return {
    currentActor: async () => session.actor,
    requireActor: async () => {
      if (!session.actor) throw new HttpError(401, "unauthenticated", "Sign in to continue.");
      return session.actor;
    },
  };
});

const dayRoute = await import("@/app/api/trips/[tripId]/days/[date]/route");
const calendarRoute = await import("@/app/api/trips/[tripId]/calendar.ics/route");
const chatRoute = await import("@/app/api/trips/[tripId]/chat/route");

const ORIGIN = "http://localhost:3000";

function jsonReq(method: string, path: string, body?: unknown, origin: string | null = ORIGIN): Request {
  return new Request(`${ORIGIN}${path}`, {
    method,
    headers: { "content-type": "application/json", ...(origin ? { origin } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function getReq(path: string): Request {
  return new Request(`${ORIGIN}${path}`, { method: "GET" });
}

const ctx = <T extends object>(p: T) => ({ params: Promise.resolve(p) });

async function tableExists(name: string): Promise<boolean> {
  const row = await sql<{ exists: boolean }>`
    select exists (
      select 1 from information_schema.tables where table_schema = 'public' and table_name = ${name}
    ) as exists
  `.execute(testDb());
  return row.rows[0]?.exists === true;
}

describe("0017_trip_day_notes migration", () => {
  beforeEach(async () => {
    await reset();
  });

  it("enforces title/note length constraints, cascades on trip delete, and reverses cleanly", async () => {
    expect(await tableExists("trip_day_notes")).toBe(true);
    const owner = await makeActor("owner@example.com", "Link");
    const trip = await createTrip(testDb(), owner, tripInput, NOW);

    // Empty string title violates char_length between 1 and 120
    await expect(
      testDb()
        .insertInto("trip_day_notes")
        .values({ trip_id: trip.id, local_date: "2026-11-15", title: "", note: null })
        .execute(),
    ).rejects.toMatchObject({ code: "23514" });

    // Over-length title (> 120) violates check
    await expect(
      testDb()
        .insertInto("trip_day_notes")
        .values({ trip_id: trip.id, local_date: "2026-11-15", title: "x".repeat(121), note: null })
        .execute(),
    ).rejects.toMatchObject({ code: "23514" });

    // Empty string note violates char_length between 1 and 2000
    await expect(
      testDb()
        .insertInto("trip_day_notes")
        .values({ trip_id: trip.id, local_date: "2026-11-15", title: null, note: "" })
        .execute(),
    ).rejects.toMatchObject({ code: "23514" });

    // Over-length note (> 2000) violates check
    await expect(
      testDb()
        .insertInto("trip_day_notes")
        .values({ trip_id: trip.id, local_date: "2026-11-15", title: null, note: "n".repeat(2001) })
        .execute(),
    ).rejects.toMatchObject({ code: "23514" });

    // Boundary lengths succeed
    await testDb()
      .insertInto("trip_day_notes")
      .values({ trip_id: trip.id, local_date: "2026-11-15", title: "t".repeat(120), note: "n".repeat(2000) })
      .execute();

    // Cascade delete with parent trip
    await testDb().deleteFrom("trips").where("id", "=", trip.id).execute();
    expect(await testDb().selectFrom("trip_day_notes").select("trip_id").execute()).toEqual([]);

    // Reverses via down() and reapplies via up()
    const rawDb = testDb() as unknown as Kysely<unknown>;
    await m0017.down(rawDb);
    try {
      expect(await tableExists("trip_day_notes")).toBe(false);
    } finally {
      await m0017.up(rawDb);
    }
    expect(await tableExists("trip_day_notes")).toBe(true);
  });
});

describe("PUT /api/trips/[tripId]/days/[date] (PLAN-7)", () => {
  let owner: Actor, editor: Actor, viewer: Actor, stranger: Actor;

  beforeEach(async () => {
    await reset();
    owner = await makeActor("owner@example.com", "Link");
    editor = await makeActor("editor@example.com", "Alex");
    viewer = await makeActor("viewer@example.com", "Sam");
    stranger = await makeActor("stranger@example.com", "Eve");
    session.actor = null;
  });

  it("lets owner and editor upsert and clear day notes, bumping trip version, with no-store", async () => {
    const t = await createTrip(testDb(), owner, tripInput, NOW);
    await grant(t.id, editor, "accepted", "editor");

    const v0 = (await getTripDetail(testDb(), owner, t.id, NOW)).trip.version;

    // Owner upserts a day note (whitespace trimmed)
    session.actor = owner;
    const put1 = await dayRoute.PUT(
      jsonReq("PUT", `/api/trips/${t.id}/days/2026-11-15`, {
        title: "  Arrival in Kyoto  ",
        note: "  Pick up pocket Wi-Fi at airport  ",
      }),
      ctx({ tripId: t.id, date: "2026-11-15" }),
    );
    expect(put1.status).toBe(200);
    expect(put1.headers.get("cache-control")).toContain("private");
    expect(put1.headers.get("cache-control")).toContain("no-store");
    expect(await put1.json()).toEqual({
      title: "Arrival in Kyoto",
      note: "Pick up pocket Wi-Fi at airport",
    });

    const d1 = await getTripDetail(testDb(), owner, t.id, NOW);
    expect(d1.trip.version).toBe(v0 + 1);
    expect(d1.dayNotes).toEqual({
      "2026-11-15": { title: "Arrival in Kyoto", note: "Pick up pocket Wi-Fi at airport" },
    });

    // Editor updates the same date
    session.actor = editor;
    const put2 = await dayRoute.PUT(
      jsonReq("PUT", `/api/trips/${t.id}/days/2026-11-15`, { title: "Shrines & temples", note: null }),
      ctx({ tripId: t.id, date: "2026-11-15" }),
    );
    expect(put2.status).toBe(200);
    expect(await put2.json()).toEqual({ title: "Shrines & temples", note: null });

    const d2 = await getTripDetail(testDb(), editor, t.id, NOW);
    expect(d2.trip.version).toBe(v0 + 2);
    expect(d2.dayNotes).toEqual({ "2026-11-15": { title: "Shrines & temples", note: null } });

    // Clearing both title and note deletes the row cleanly and bumps version
    const put3 = await dayRoute.PUT(
      jsonReq("PUT", `/api/trips/${t.id}/days/2026-11-15`, { title: "   ", note: "" }),
      ctx({ tripId: t.id, date: "2026-11-15" }),
    );
    expect(put3.status).toBe(200);
    expect(await put3.json()).toEqual({ title: null, note: null });

    const d3 = await getTripDetail(testDb(), owner, t.id, NOW);
    expect(d3.trip.version).toBe(v0 + 3);
    expect(d3.dayNotes).toEqual({});
    expect(await testDb().selectFrom("trip_day_notes").selectAll().where("trip_id", "=", t.id).execute()).toEqual([]);
  });

  it("enforces session, Origin check, role permissions, and input validation", async () => {
    const t = await createTrip(testDb(), owner, tripInput, NOW);
    await grant(t.id, viewer, "accepted", "viewer");

    // Signed out -> 401
    const unauth = await dayRoute.PUT(
      jsonReq("PUT", `/api/trips/${t.id}/days/2026-11-15`, { title: "Day 1" }),
      ctx({ tripId: t.id, date: "2026-11-15" }),
    );
    expect(unauth.status).toBe(401);

    // Bad or missing Origin -> 403
    session.actor = owner;
    expect(
      (
        await dayRoute.PUT(
          jsonReq("PUT", `/api/trips/${t.id}/days/2026-11-15`, { title: "Day 1" }, "https://evil.example"),
          ctx({ tripId: t.id, date: "2026-11-15" }),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await dayRoute.PUT(
          jsonReq("PUT", `/api/trips/${t.id}/days/2026-11-15`, { title: "Day 1" }, null),
          ctx({ tripId: t.id, date: "2026-11-15" }),
        )
      ).status,
    ).toBe(403);

    // Viewer -> 403
    session.actor = viewer;
    expect(
      (
        await dayRoute.PUT(
          jsonReq("PUT", `/api/trips/${t.id}/days/2026-11-15`, { title: "Day 1" }),
          ctx({ tripId: t.id, date: "2026-11-15" }),
        )
      ).status,
    ).toBe(403);

    // Stranger -> 404 (even with bad date)
    session.actor = stranger;
    expect(
      (
        await dayRoute.PUT(
          jsonReq("PUT", `/api/trips/${t.id}/days/not-a-date`, { title: "Day 1" }),
          ctx({ tripId: t.id, date: "not-a-date" }),
        )
      ).status,
    ).toBe(404);

    // Validation failures -> 422
    session.actor = owner;
    expect(
      (
        await dayRoute.PUT(
          jsonReq("PUT", `/api/trips/${t.id}/days/2026-02-30`, { title: "Day 1" }),
          ctx({ tripId: t.id, date: "2026-02-30" }),
        )
      ).status,
    ).toBe(422);
    // Date outside trip range with no item on that date -> 422
    expect(
      (
        await dayRoute.PUT(
          jsonReq("PUT", `/api/trips/${t.id}/days/9999-12-31`, { title: "Way off" }),
          ctx({ tripId: t.id, date: "9999-12-31" }),
        )
      ).status,
    ).toBe(422);
    // Date outside trip range WITH a live item on that date -> 200
    await createItem(testDb(), owner, t.id, event({ localDate: "2026-11-14", localTime: "20:00" }));
    expect(
      (
        await dayRoute.PUT(
          jsonReq("PUT", `/api/trips/${t.id}/days/2026-11-14`, { title: "Night before" }),
          ctx({ tripId: t.id, date: "2026-11-14" }),
        )
      ).status,
    ).toBe(200);
    // NUL byte in title or note -> 422 (never 500 from Postgres)
    expect(
      (
        await dayRoute.PUT(
          jsonReq("PUT", `/api/trips/${t.id}/days/2026-11-15`, { title: "Bad\u0000title" }),
          ctx({ tripId: t.id, date: "2026-11-15" }),
        )
      ).status,
    ).toBe(422);
    expect(
      (
        await dayRoute.PUT(
          jsonReq("PUT", `/api/trips/${t.id}/days/2026-11-15`, { note: "Bad\u0000note" }),
          ctx({ tripId: t.id, date: "2026-11-15" }),
        )
      ).status,
    ).toBe(422);
    expect(
      (
        await dayRoute.PUT(
          jsonReq("PUT", `/api/trips/${t.id}/days/2026-11-15`, { title: "x".repeat(121) }),
          ctx({ tripId: t.id, date: "2026-11-15" }),
        )
      ).status,
    ).toBe(422);
    expect(
      (
        await dayRoute.PUT(
          jsonReq("PUT", `/api/trips/${t.id}/days/2026-11-15`, { note: "n".repeat(2001) }),
          ctx({ tripId: t.id, date: "2026-11-15" }),
        )
      ).status,
    ).toBe(422);
    expect(
      (
        await dayRoute.PUT(
          jsonReq("PUT", `/api/trips/${t.id}/days/2026-11-15`, { title: "Ok", unexpected: true }),
          ctx({ tripId: t.id, date: "2026-11-15" }),
        )
      ).status,
    ).toBe(422);
  });
});

describe("GET /api/trips/[tripId]/calendar.ics (TRIP-12)", () => {
  let owner: Actor, editor: Actor, viewer: Actor, stranger: Actor;

  beforeEach(async () => {
    await reset();
    owner = await makeActor("owner@example.com", "Link");
    editor = await makeActor("editor@example.com", "Alex");
    viewer = await makeActor("viewer@example.com", "Sam");
    stranger = await makeActor("stranger@example.com", "Eve");
    session.actor = null;
  });

  it("allows owner, editor, and viewer to export valid .ics, filters by ?day=, and blocks strangers/unauthenticated", async () => {
    const t = await createTrip(testDb(), owner, tripInput, NOW);
    await grant(t.id, editor, "accepted", "editor");
    await grant(t.id, viewer, "accepted", "viewer");

    const hotel = await createItem(
      testDb(),
      owner,
      t.id,
      event({
        type: "lodging",
        title: "Park Hyatt Kyoto",
        localDate: "2026-11-15",
        localTime: null,
        durationMinutes: 4320, // 3 nights: 15, 16, 17
      }),
    );
    const day1Item = await createItem(
      testDb(),
      owner,
      t.id,
      event({ title: "Kiyomizu-dera", localDate: "2026-11-15", localTime: "09:00", durationMinutes: 90 }),
    );
    const day2Flight = await createItem(
      testDb(),
      owner,
      t.id,
      flight({
        title: "ITM to HND",
        bookingStatus: "booked",
        airline: "JAL",
        flightNumber: "JL114",
        departure: {
          airportCode: "ITM",
          localDateTime: "2026-11-16T11:30",
          timeZone: "Asia/Tokyo",
          timeDisambiguation: null,
        },
        arrival: {
          airportCode: "HND",
          localDateTime: "2026-11-16T12:40",
          timeZone: "Asia/Tokyo",
          timeDisambiguation: null,
        },
      }),
    );
    await upsertDayNote(testDb(), owner, t.id, "2026-11-16", { title: "Transfer to Tokyo", note: "Ship bags ahead" });

    // Signed out -> 401
    const unauth = await calendarRoute.GET(getReq(`/api/trips/${t.id}/calendar.ics`), ctx({ tripId: t.id }));
    expect(unauth.status).toBe(401);

    // Stranger -> 404
    session.actor = stranger;
    const denied = await calendarRoute.GET(getReq(`/api/trips/${t.id}/calendar.ics`), ctx({ tripId: t.id }));
    expect(denied.status).toBe(404);

    // Owner, editor, and viewer all succeed
    for (const actor of [owner, editor, viewer]) {
      session.actor = actor;
      const res = await calendarRoute.GET(getReq(`/api/trips/${t.id}/calendar.ics`), ctx({ tripId: t.id }));
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("text/calendar; charset=utf-8");
      expect(res.headers.get("content-disposition")).toBe('attachment; filename="kyoto-tokyo.ics"');
      expect(res.headers.get("cache-control")).toBe("private, no-store");

      const body = await res.text();
      expect(body).toContain("BEGIN:VCALENDAR");
      expect(body).toContain(`UID:${hotel.id}@fieldnotes`);
      expect(body).toContain(`UID:${day1Item.id}@fieldnotes`);
      expect(body).toContain(`UID:${day2Flight.id}@fieldnotes`);
    }

    // ?day= filter returns that day's events + continuing lodging, with day-scoped filename
    session.actor = viewer;
    const dayRes = await calendarRoute.GET(
      getReq(`/api/trips/${t.id}/calendar.ics?day=2026-11-16`),
      ctx({ tripId: t.id }),
    );
    expect(dayRes.status).toBe(200);
    expect(dayRes.headers.get("content-disposition")).toBe('attachment; filename="kyoto-tokyo-2026-11-16.ics"');
    const dayBody = (await dayRes.text()).replace(/\r\n /g, "");
    expect(dayBody).not.toContain(`UID:${day1Item.id}@fieldnotes`);
    expect(dayBody).toContain(`UID:${day2Flight.id}@fieldnotes`);
    expect(dayBody).toContain(`UID:${hotel.id}@fieldnotes`);
    expect(dayBody).toContain("Transfer to Tokyo: Ship bags ahead");

    // Invalid ?day= returns 422
    const badDay = await calendarRoute.GET(
      getReq(`/api/trips/${t.id}/calendar.ics?day=2026-99-99`),
      ctx({ tripId: t.id }),
    );
    expect(badDay.status).toBe(422);
    expect(badDay.headers.get("cache-control")).toContain("no-store");
  });
});

describe("AI Planner context includes day notes (PLAN-7 + CHAT-3)", () => {
  let server: Server;
  let mockBaseUrl = "";
  const seenInstructions: string[] = [];

  beforeAll(async () => {
    server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { instructions?: string };
      if (typeof parsed.instructions === "string") seenInstructions.push(parsed.instructions);
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write(
        `event: response.output_text.delta\ndata: ${JSON.stringify({ type: "response.output_text.delta", delta: "Got it!" })}\n\n`,
      );
      res.write(
        `event: response.completed\ndata: ${JSON.stringify({ type: "response.completed", response: { output: [] } })}\n\n`,
      );
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const addr = server.address();
    if (addr && typeof addr === "object") mockBaseUrl = `http://127.0.0.1:${addr.port}/v1`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(async () => {
    await reset();
    resetRateLimits();
    seenInstructions.length = 0;
    vi.stubEnv("AI_BASE_URL", mockBaseUrl);
    vi.stubEnv("AI_API_KEY", "test-key");
    vi.stubEnv("AI_MODEL", "gpt-5.4");
    vi.stubEnv("AI_API_MODE", "responses");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("includes persisted day titles and notes in the live trip snapshot and omits orphaned off-trip notes", async () => {
    const owner = await makeActor("owner@example.com", "Link");
    const t = await createTrip(testDb(), owner, tripInput, NOW);
    await upsertDayNote(testDb(), owner, t.id, "2026-11-15", {
      title: "Higashiyama & Gion",
      note: "Wear slip-on shoes for temples",
    });
    // Simulate an orphaned note left behind after shrinking trip dates.
    await testDb()
      .insertInto("trip_day_notes")
      .values({ trip_id: t.id, local_date: "2027-01-01", title: "Orphaned date", note: "Should be excluded" })
      .execute();

    session.actor = owner;
    const res = await chatRoute.POST(
      jsonReq("POST", `/api/trips/${t.id}/chat`, { message: "What is our focus on Day 1?" }),
      ctx({ tripId: t.id }),
    );
    expect(res.status).toBe(200);
    // Drain SSE stream to ensure the turn finishes
    await res.text();

    expect(seenInstructions).toHaveLength(1);
    const instructions = seenInstructions[0]!;
    expect(instructions).toContain("Higashiyama & Gion");
    expect(instructions).toContain("Wear slip-on shoes for temples");
    expect(instructions).toContain('"2026-11-15"');
    expect(instructions).not.toContain("Orphaned date");
    expect(instructions).not.toContain("Should be excluded");
  });
});

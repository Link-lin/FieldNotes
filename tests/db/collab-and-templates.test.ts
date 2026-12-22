import { beforeEach, describe, expect, it, vi } from "vitest";
import { sql, type Kysely } from "kysely";
import * as m0019 from "../../db/migrations/0019_idea_stars";
import type { Actor } from "@/server/auth/actor";
import { buildTripContext } from "@/server/modules/ai/context";
import { createIdea } from "@/server/modules/ideas/ideas.service";
import { createItem } from "@/server/modules/items/items.service";
import { createTrip, getTripDetail, upsertDayNote } from "@/server/modules/trips/trips.service";
import type { IdeaStarResultDTO, TripSummaryDTO } from "@/shared/dto";
import { event, flight, grant, makeActor, NOW, reset, testDb, tripInput } from "./helpers";

const session = vi.hoisted(() => ({ actor: null as Actor | null }));
vi.mock("@/server/auth/session", async () => {
  const { HttpError } = await import("@/server/core/http/errors");
  return {
    requireActor: async () => {
      if (!session.actor) throw new HttpError(401, "unauthenticated", "Sign in to continue.");
      return session.actor;
    },
  };
});

import * as ideaStarRoute from "@/app/api/trips/[tripId]/ideas/[ideaId]/star/route";
import * as duplicatePlacesRoute from "@/app/api/trips/[tripId]/duplicate-places/route";

const ORIGIN = "http://localhost:3000";

function req(method: string, path: string, body?: unknown, extraHeaders: Record<string, string> = {}) {
  return new Request(`${ORIGIN}${path}`, {
    method,
    headers: {
      ...(method !== "GET" ? { origin: ORIGIN } : {}),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...extraHeaders,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

async function tableExists(name: string): Promise<boolean> {
  const row = await sql<{ exists: boolean }>`
    select exists (
      select 1 from information_schema.tables where table_schema = 'public' and table_name = ${name}
    ) as exists
  `.execute(testDb());
  return row.rows[0]?.exists === true;
}

describe("0019_idea_stars migration and cascades (IDEA-4)", () => {
  beforeEach(async () => {
    await reset();
  });

  it("supports clean down/up, primary key uniqueness, and cascade delete on idea and user", async () => {
    const owner = await makeActor("owner@example.com", "Link");
    const editor = await makeActor("editor@example.com", "Alex");
    const trip = await createTrip(testDb(), owner, tripInput, NOW);
    await grant(trip.id, editor, "accepted", "editor");

    const idea1 = await createIdea(testDb(), owner, trip.id, {
      type: "meal",
      title: "Ramen alley",
      location: null,
      notes: null,
      links: [],
      estimatedPrice: null,
    });
    const idea2 = await createIdea(testDb(), owner, trip.id, {
      type: "activity",
      title: "Philosopher's Path",
      location: null,
      notes: null,
      links: [],
      estimatedPrice: null,
    });

    await testDb().insertInto("trip_idea_stars").values({ idea_id: idea1.id, user_id: owner.userId }).execute();
    await testDb().insertInto("trip_idea_stars").values({ idea_id: idea2.id, user_id: editor.userId }).execute();

    // Duplicate (idea_id, user_id) violates composite primary key
    await expect(
      testDb().insertInto("trip_idea_stars").values({ idea_id: idea1.id, user_id: owner.userId }).execute(),
    ).rejects.toMatchObject({ code: "23505" });

    // Deleting an idea cascades its stars
    await testDb().deleteFrom("trip_ideas").where("id", "=", idea1.id).execute();
    const afterIdeaDelete = await testDb().selectFrom("trip_idea_stars").selectAll().execute();
    expect(afterIdeaDelete).toHaveLength(1);
    expect(afterIdeaDelete[0]!.idea_id).toBe(idea2.id);

    // Deleting a user cascades their stars
    await testDb().deleteFrom("User").where("id", "=", editor.userId).execute();
    const afterUserDelete = await testDb().selectFrom("trip_idea_stars").selectAll().execute();
    expect(afterUserDelete).toHaveLength(0);

    // Clean down() and up()
    const unknownDb = testDb() as unknown as Kysely<unknown>;
    await m0019.down(unknownDb);
    expect(await tableExists("trip_idea_stars")).toBe(false);
    await m0019.up(unknownDb);
    expect(await tableExists("trip_idea_stars")).toBe(true);
  });
});

describe("POST /api/trips/[tripId]/ideas/[ideaId]/star (IDEA-4)", () => {
  let owner: Actor;
  let editor: Actor;
  let viewer: Actor;
  let stranger: Actor;

  beforeEach(async () => {
    await reset();
    owner = await makeActor("owner@example.com", "Link");
    editor = await makeActor("editor@example.com", "Alex");
    viewer = await makeActor("viewer@example.com", "Sam");
    stranger = await makeActor("stranger@example.com", "Pat");
    session.actor = owner;
  });

  it("enforces role matrix, Origin/auth checks, idempotent toggling, version bumps, and AI context stars", async () => {
    const trip = await createTrip(testDb(), owner, tripInput, NOW);
    const otherTrip = await createTrip(testDb(), owner, { ...tripInput, title: "Other trip" }, NOW);
    await grant(trip.id, editor, "accepted", "editor");
    await grant(trip.id, viewer, "accepted", "viewer");

    const ideaA = await createIdea(testDb(), owner, trip.id, {
      type: "meal",
      title: "Gion Tofu",
      location: "Gion",
      notes: null,
      links: [],
      estimatedPrice: null,
    });
    const ideaB = await createIdea(testDb(), owner, trip.id, {
      type: "activity",
      title: "Arashiyama Bamboo Grove",
      location: "Arashiyama",
      notes: null,
      links: [],
      estimatedPrice: null,
    });

    // Wrong origin -> 403
    const badOriginRes = await ideaStarRoute.POST(
      new Request(`${ORIGIN}/api/trips/${trip.id}/ideas/${ideaA.id}/star`, {
        method: "POST",
        headers: { origin: "https://evil.example", "content-type": "application/json" },
        body: JSON.stringify({}),
      }),
      { params: Promise.resolve({ tripId: trip.id, ideaId: ideaA.id }) },
    );
    expect(badOriginRes.status).toBe(403);

    // Unauthenticated -> 401
    session.actor = null;
    const unauthRes = await ideaStarRoute.POST(req("POST", `/api/trips/${trip.id}/ideas/${ideaA.id}/star`, {}), {
      params: Promise.resolve({ tripId: trip.id, ideaId: ideaA.id }),
    });
    expect(unauthRes.status).toBe(401);

    // Viewer -> 403
    session.actor = viewer;
    const viewerRes = await ideaStarRoute.POST(req("POST", `/api/trips/${trip.id}/ideas/${ideaA.id}/star`, {}), {
      params: Promise.resolve({ tripId: trip.id, ideaId: ideaA.id }),
    });
    expect(viewerRes.status).toBe(403);
    expect(viewerRes.headers.get("cache-control")).toBe("private, no-store");

    // Stranger -> 404
    session.actor = stranger;
    const strangerRes = await ideaStarRoute.POST(req("POST", `/api/trips/${trip.id}/ideas/${ideaA.id}/star`, {}), {
      params: Promise.resolve({ tripId: trip.id, ideaId: ideaA.id }),
    });
    expect(strangerRes.status).toBe(404);

    // Cross-trip ideaId -> 404, invalid UUID -> 404
    session.actor = owner;
    const crossRes = await ideaStarRoute.POST(req("POST", `/api/trips/${otherTrip.id}/ideas/${ideaA.id}/star`, {}), {
      params: Promise.resolve({ tripId: otherTrip.id, ideaId: ideaA.id }),
    });
    expect(crossRes.status).toBe(404);
    const badUuidRes = await ideaStarRoute.POST(req("POST", `/api/trips/${trip.id}/ideas/not-a-uuid/star`, {}), {
      params: Promise.resolve({ tripId: trip.id, ideaId: "not-a-uuid" }),
    });
    expect(badUuidRes.status).toBe(404);

    // Owner stars ideaA with toggle ({}), bumps trips.version
    const v0 = (await getTripDetail(testDb(), owner, trip.id, NOW)).trip.version;
    const ownerStarRes = await ideaStarRoute.POST(req("POST", `/api/trips/${trip.id}/ideas/${ideaA.id}/star`, {}), {
      params: Promise.resolve({ tripId: trip.id, ideaId: ideaA.id }),
    });
    expect(ownerStarRes.status).toBe(200);
    expect(ownerStarRes.headers.get("cache-control")).toBe("private, no-store");
    expect((await ownerStarRes.json()) as IdeaStarResultDTO).toEqual({
      ideaId: ideaA.id,
      starCount: 1,
      starredByMe: true,
    });
    const v1 = (await getTripDetail(testDb(), owner, trip.id, NOW)).trip.version;
    expect(v1).toBe(v0 + 1);

    // Idempotent desired:true does not double-count or bump version
    const ownerIdempRes = await ideaStarRoute.POST(
      req("POST", `/api/trips/${trip.id}/ideas/${ideaA.id}/star`, { starred: true }),
      { params: Promise.resolve({ tripId: trip.id, ideaId: ideaA.id }) },
    );
    expect(ownerIdempRes.status).toBe(200);
    expect((await ownerIdempRes.json()) as IdeaStarResultDTO).toEqual({
      ideaId: ideaA.id,
      starCount: 1,
      starredByMe: true,
    });
    expect((await getTripDetail(testDb(), owner, trip.id, NOW)).trip.version).toBe(v1);

    // Editor also stars ideaA -> starCount 2, starredByMe per user, zero other user IDs/emails leaked
    session.actor = editor;
    const editorStarRes = await ideaStarRoute.POST(
      req("POST", `/api/trips/${trip.id}/ideas/${ideaA.id}/star`, { starred: true }),
      { params: Promise.resolve({ tripId: trip.id, ideaId: ideaA.id }) },
    );
    expect(editorStarRes.status).toBe(200);
    expect((await editorStarRes.json()) as IdeaStarResultDTO).toEqual({
      ideaId: ideaA.id,
      starCount: 2,
      starredByMe: true,
    });

    // Viewer sees starCount=2, starredByMe=false
    const viewerDetail = await getTripDetail(testDb(), viewer, trip.id, NOW);
    const viewerIdeaA = viewerDetail.ideas.find((i) => i.id === ideaA.id)!;
    const viewerIdeaB = viewerDetail.ideas.find((i) => i.id === ideaB.id)!;
    expect(viewerIdeaA.starCount).toBe(2);
    expect(viewerIdeaA.starredByMe).toBe(false);
    expect(Object.keys(viewerIdeaA)).not.toContain("userIds");
    expect(viewerIdeaB.starCount).toBe(0);
    expect(viewerIdeaB.starredByMe).toBe(false);

    // AI context includes stars when > 0 and omits when 0
    const tripRow = await testDb().selectFrom("trips").selectAll().where("id", "=", trip.id).executeTakeFirstOrThrow();
    const ownerDetail = await getTripDetail(testDb(), owner, trip.id, NOW);
    const ctx = buildTripContext({
      trip: tripRow,
      role: "owner",
      items: ownerDetail.items,
      ideas: ownerDetail.ideas,
      pendingProposals: [],
      today: ownerDetail.trip.today,
      nowMs: NOW.getTime(),
    });
    const snapshot = JSON.parse(ctx.split("Current live trip snapshot (JSON):\n")[1]!) as {
      ideas: Array<{ id: string; stars?: number }>;
    };
    expect(snapshot.ideas.find((i) => i.id === ideaA.id)?.stars).toBe(2);
    expect(snapshot.ideas.find((i) => i.id === ideaB.id)?.stars).toBeUndefined();

    // Owner toggles off -> starCount becomes 1, editor still starred
    session.actor = owner;
    const unstarRes = await ideaStarRoute.POST(req("POST", `/api/trips/${trip.id}/ideas/${ideaA.id}/star`, {}), {
      params: Promise.resolve({ tripId: trip.id, ideaId: ideaA.id }),
    });
    expect(unstarRes.status).toBe(200);
    expect((await unstarRes.json()) as IdeaStarResultDTO).toEqual({
      ideaId: ideaA.id,
      starCount: 1,
      starredByMe: false,
    });
    expect(
      (await getTripDetail(testDb(), editor, trip.id, NOW)).ideas.find((i) => i.id === ideaA.id)?.starredByMe,
    ).toBe(true);

    // Empty request body toggles cleanly; malformed non-JSON -> 400; wrong field type -> 422
    const emptyToggleOn = await ideaStarRoute.POST(
      new Request(`${ORIGIN}/api/trips/${trip.id}/ideas/${ideaA.id}/star`, {
        method: "POST",
        headers: { origin: ORIGIN },
      }),
      { params: Promise.resolve({ tripId: trip.id, ideaId: ideaA.id }) },
    );
    expect(emptyToggleOn.status).toBe(200);
    expect((await emptyToggleOn.json()) as IdeaStarResultDTO).toEqual({
      ideaId: ideaA.id,
      starCount: 2,
      starredByMe: true,
    });

    const badJsonRes = await ideaStarRoute.POST(
      new Request(`${ORIGIN}/api/trips/${trip.id}/ideas/${ideaA.id}/star`, {
        method: "POST",
        headers: { origin: ORIGIN, "content-type": "application/json" },
        body: "{bad json",
      }),
      { params: Promise.resolve({ tripId: trip.id, ideaId: ideaA.id }) },
    );
    expect(badJsonRes.status).toBe(400);

    const badTypeRes = await ideaStarRoute.POST(
      req("POST", `/api/trips/${trip.id}/ideas/${ideaA.id}/star`, { starred: "yes" }),
      { params: Promise.resolve({ tripId: trip.id, ideaId: ideaA.id }) },
    );
    expect(badTypeRes.status).toBe(422);

    // Active-member scoping: downgrading editor to viewer excludes their star from starCount immediately
    await testDb()
      .updateTable("trip_viewers")
      .set({ role: "viewer" })
      .where("trip_id", "=", trip.id)
      .where("viewer_user_id", "=", editor.userId)
      .execute();

    const afterDowngradeOwner = await getTripDetail(testDb(), owner, trip.id, NOW);
    expect(afterDowngradeOwner.ideas.find((i) => i.id === ideaA.id)?.starCount).toBe(1);
    const afterDowngradeViewer = await getTripDetail(testDb(), editor, trip.id, NOW);
    expect(afterDowngradeViewer.ideas.find((i) => i.id === ideaA.id)?.starCount).toBe(1);
    expect(afterDowngradeViewer.ideas.find((i) => i.id === ideaA.id)?.starredByMe).toBe(false);

    // Revoking editor grant altogether also excludes their vote (even with owner unstarred -> 0)
    await testDb()
      .updateTable("trip_viewers")
      .set({ role: "editor", status: "revoked", invitation_token_hash: null, revoked_at: NOW })
      .where("trip_id", "=", trip.id)
      .where("viewer_user_id", "=", editor.userId)
      .execute();
    const afterRevokeOwner = await getTripDetail(testDb(), owner, trip.id, NOW);
    expect(afterRevokeOwner.ideas.find((i) => i.id === ideaA.id)?.starCount).toBe(1);
    await ideaStarRoute.POST(
      new Request(`${ORIGIN}/api/trips/${trip.id}/ideas/${ideaA.id}/star`, {
        method: "POST",
        headers: { origin: ORIGIN },
      }),
      { params: Promise.resolve({ tripId: trip.id, ideaId: ideaA.id }) },
    );
    const afterAllUnstarred = await getTripDetail(testDb(), owner, trip.id, NOW);
    expect(afterAllUnstarred.ideas.find((i) => i.id === ideaA.id)?.starCount).toBe(0);
  });
});

describe("POST /api/trips/[tripId]/duplicate-places (DASH-9)", () => {
  let owner: Actor;
  let sharedOwner: Actor;
  let nonAllowlistedEditor: Actor;
  let stranger: Actor;

  beforeEach(async () => {
    await reset();
    owner = await makeActor("owner@example.com", "Link");
    sharedOwner = await makeActor("second-owner@example.com", "Mina");
    nonAllowlistedEditor = await makeActor("editor@example.com", "Alex");
    stranger = await makeActor("stranger@example.com", "Pat");
    session.actor = owner;
  });

  async function seedRichSourceTrip() {
    const source = await createTrip(testDb(), owner, tripInput, NOW);
    await grant(source.id, sharedOwner, "accepted", "viewer");
    await grant(source.id, nonAllowlistedEditor, "accepted", "editor");

    // Flight (must be excluded)
    await createItem(
      testDb(),
      owner,
      source.id,
      flight({
        title: "SFO to NRT Flight",
        confirmationRef: "PNR-FLIGHT-SECRET",
        bookingStatus: "booked",
        airline: "ANA",
        flightNumber: "NH 7",
        departure: {
          airportCode: "SFO",
          localDateTime: "2026-11-15T11:00",
          timeZone: "America/Los_Angeles",
          timeDisambiguation: null,
        },
        arrival: {
          airportCode: "NRT",
          localDateTime: "2026-11-16T15:15",
          timeZone: "Asia/Tokyo",
          timeDisambiguation: null,
        },
        paidPrice: { amount: "1200.00", currency: "USD", paidDate: "2026-09-01" },
      }),
      NOW,
    );

    // Lodging with map_url, Gmail link, public link, notes, prices, paidPrice, confirmationRef
    const stay = await createItem(
      testDb(),
      owner,
      source.id,
      event({
        type: "lodging",
        title: "Hoshinoya Kyoto",
        location: "Arashiyama, Kyoto",
        notes: "Private boat pickup code 8844",
        links: [
          { label: "Gmail confirmation", url: "https://mail.google.com/mail/#all/18f999" },
          { label: "Trailing dot Gmail", url: "https://mail.google.com./mail/u/0/#all/dot" },
          { label: "Policy PDF", url: "https://example.com/policies/test-policy.pdf" },
          { label: "Hotel site", url: "https://hoshinoya.com/kyoto/" },
        ],
        mapUrl: "https://www.openstreetmap.org/?mlat=35.01230&mlon=135.66770",
        bookingStatus: "booked",
        plannedPrice: { amount: "900.00", currency: "USD", label: "quote" },
        paidPrice: { amount: "900.00", currency: "USD", paidDate: "2026-09-02" },
        confirmationRef: "HOTEL-REF-99",
        localDate: "2026-11-16",
        localTime: "15:00",
      }),
      NOW,
    );

    // Mark an automatic lookup pin on a separate activity to ensure pin_source is preserved in itinerary mode
    const shrine = await createItem(
      testDb(),
      owner,
      source.id,
      event({
        type: "activity",
        title: "Fushimi Inari Taisha",
        location: "Fushimi Ward, Kyoto",
        notes: "Go before 7am",
        links: [{ label: "Email ticket", url: "https://0.mail.google.com/mail/u/0/#all/abc" }],
        mapUrl: "https://www.openstreetmap.org/?mlat=34.96714&mlon=135.77267",
        bookingStatus: "needs_booking",
        bookingDueDate: "2026-10-01",
      }),
      NOW,
    );
    await testDb().updateTable("plan_items").set({ pin_source: "lookup" }).where("id", "=", shrine.id).execute();

    // Duplicate title in same category (case/whitespace variation) -> should deduplicate
    await createItem(
      testDb(),
      owner,
      source.id,
      event({
        type: "activity",
        title: "fushimi inari   taisha",
        location: "Duplicate",
        localDate: "2026-11-18",
        localTime: "10:00",
      }),
      NOW,
    );

    // Day note & chat message & proposal & checklist item on source (must never copy)
    await upsertDayNote(testDb(), owner, source.id, "2026-11-16", { title: "Arrival", note: "Rest early" });
    await testDb()
      .insertInto("trip_checklist_items")
      .values({ trip_id: source.id, category: "documents", label: "Passport" })
      .execute();
    await testDb()
      .insertInto("trip_chat_messages")
      .values({ trip_id: source.id, user_id: owner.userId, role: "user", content: "Private chat" })
      .execute();

    // Saved ideas: one matching Fushimi Inari (deduped), one distinct meal with map link & Gmail link
    await createIdea(testDb(), owner, source.id, {
      type: "activity",
      title: "Fushimi Inari Taisha",
      location: "Kyoto",
      notes: "Should dedupe against live item",
      links: [],
      estimatedPrice: null,
    });
    await createIdea(testDb(), owner, source.id, {
      type: "meal",
      title: "Nishiki Market",
      location: "Nakagyo Ward, Kyoto",
      notes: "Try yuba",
      links: [
        { label: "Gmail msg", url: "https://mail.google.com/mail/#all/nishiki" },
        { label: "Map", url: "https://maps.apple.com/?ll=35.00500,135.76490" },
      ],
      estimatedPrice: { amount: "40.00", currency: "USD" },
    });

    return { source, stay, shrine };
  }

  it("duplicates places into clean ideas mode, strips secrets/Gmail/flights/notes by default, and allows opt-in notes", async () => {
    const { source } = await seedRichSourceTrip();

    // Allowlisted owner who is a viewer on source can duplicate places from the shared trip
    session.actor = sharedOwner;
    const res = await duplicatePlacesRoute.POST(
      req("POST", `/api/trips/${source.id}/duplicate-places`, {
        title: "Spring Kyoto Return",
        destination: "Kyoto, Japan",
        startDate: "2027-04-01",
        endDate: "2027-04-07",
        timeZone: "Asia/Tokyo",
        destinationMode: "ideas",
        includeIdeas: true,
        includeNotes: false,
      }),
      { params: Promise.resolve({ tripId: source.id }) },
    );

    expect(res.status).toBe(201);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const body = (await res.json()) as {
      trip: TripSummaryDTO;
      copiedCount: number;
      destinationMode: "ideas" | "itinerary";
    };
    expect(body.destinationMode).toBe("ideas");
    expect(body.copiedCount).toBe(3); // Hoshinoya Kyoto, Fushimi Inari Taisha, Nishiki Market
    expect(body.trip.title).toBe("Spring Kyoto Return");
    expect(body.trip.primaryOwner).toBe(true);
    expect(body.trip.atlasLocation).not.toBeNull();

    const detail = await getTripDetail(testDb(), sharedOwner, body.trip.id, NOW);
    expect(detail.items).toHaveLength(0);
    expect(detail.checklist).toHaveLength(0);
    expect(detail.dayNotes).toEqual({});
    expect(detail.trip.budget).toBeNull();
    expect(detail.ideas).toHaveLength(3);

    const hoshinoya = detail.ideas.find((i) => i.title === "Hoshinoya Kyoto")!;
    expect(hoshinoya.notes).toBeNull();
    expect(hoshinoya.estimatedPrice).toBeNull();
    expect(hoshinoya.links).toEqual([
      { label: "OpenStreetMap", url: "https://www.openstreetmap.org/?mlat=35.01230&mlon=135.66770" },
    ]);

    const nishiki = detail.ideas.find((i) => i.title === "Nishiki Market")!;
    expect(nishiki.notes).toBeNull();
    expect(nishiki.estimatedPrice).toBeNull();
    expect(nishiki.links).toEqual([{ label: "Map", url: "https://maps.apple.com/?ll=35.00500,135.76490" }]);

    // Verify zero Gmail links, zero non-map links, zero chat messages, zero viewers copied
    const detailJson = JSON.stringify(detail);
    expect(detailJson).not.toContain("mail.google.com");
    expect(detailJson).not.toContain("Policy PDF");
    expect(detailJson).not.toContain("example.com");
    expect(detailJson).not.toContain("hoshinoya.com");
    const copiedChat = await testDb()
      .selectFrom("trip_chat_messages")
      .selectAll()
      .where("trip_id", "=", body.trip.id)
      .execute();
    expect(copiedChat).toHaveLength(0);
    const copiedViewers = await testDb()
      .selectFrom("trip_viewers")
      .selectAll()
      .where("trip_id", "=", body.trip.id)
      .execute();
    expect(copiedViewers).toHaveLength(0);

    // Opt-in includeNotes: true and includeIdeas: false
    session.actor = owner;
    const notesRes = await duplicatePlacesRoute.POST(
      req("POST", `/api/trips/${source.id}/duplicate-places`, {
        title: "Kyoto Notes Copy",
        destination: "Kyoto, Japan",
        startDate: "2027-05-01",
        endDate: "2027-05-05",
        timeZone: "Asia/Tokyo",
        destinationMode: "ideas",
        includeIdeas: false,
        includeNotes: true,
      }),
      { params: Promise.resolve({ tripId: source.id }) },
    );
    expect(notesRes.status).toBe(201);
    const notesBody = (await notesRes.json()) as { trip: TripSummaryDTO; copiedCount: number };
    expect(notesBody.copiedCount).toBe(2); // excludes Nishiki Market idea
    const notesDetail = await getTripDetail(testDb(), owner, notesBody.trip.id, NOW);
    expect(notesDetail.ideas.find((i) => i.title === "Hoshinoya Kyoto")?.notes).toBe("Private boat pickup code 8844");
  });

  it("duplicates places into clean undated itinerary mode preserving coordinates/pins and stripping private fields", async () => {
    const { source } = await seedRichSourceTrip();

    session.actor = owner;
    const res = await duplicatePlacesRoute.POST(
      req("POST", `/api/trips/${source.id}/duplicate-places`, {
        title: "Kyoto Undated Template",
        destination: "Kyoto, Japan",
        startDate: "2027-06-01",
        endDate: "2027-06-06",
        timeZone: "Asia/Tokyo",
        destinationMode: "itinerary",
        includeIdeas: true,
        includeNotes: false,
      }),
      { params: Promise.resolve({ tripId: source.id }) },
    );

    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      trip: TripSummaryDTO;
      copiedCount: number;
      destinationMode: "ideas" | "itinerary";
    };
    expect(body.destinationMode).toBe("itinerary");
    expect(body.copiedCount).toBe(3);

    const detail = await getTripDetail(testDb(), owner, body.trip.id, NOW);
    expect(detail.ideas).toHaveLength(0);
    expect(detail.items).toHaveLength(3);
    expect(detail.plannedTotals).toEqual([]);
    expect(detail.paidTotals).toEqual([]);

    for (const item of detail.items) {
      expect(item.type).not.toBe("flight");
      expect(item.localDate).toBeNull();
      expect(item.localTime).toBeNull();
      expect(item.timeZone).toBeNull();
      expect(item.durationMinutes).toBeNull();
      expect(item.bookingStatus).toBe("not_required");
      expect(item.bookingDueDate).toBeNull();
      expect(item.plannedPrice).toBeNull();
      expect(item.paidPrice).toBeNull();
      expect(item.confirmationRef).toBeNull();
      expect(item.notes).toBeNull();
      expect(item.source).toBe("manual");
      const itemLinksJson = JSON.stringify(item.links);
      expect(itemLinksJson).not.toContain("mail.google.com");
      expect(itemLinksJson).not.toContain("Policy PDF");
      expect(itemLinksJson).not.toContain("example.com");
      expect(itemLinksJson).not.toContain("hoshinoya.com");
    }

    const shrine = detail.items.find((i) => i.title === "Fushimi Inari Taisha")!;
    expect(shrine.location).toBe("Fushimi Ward, Kyoto");
    expect(shrine.mapUrl).toBe("https://www.openstreetmap.org/?mlat=34.96714&mlon=135.77267");
    expect(shrine.coordinates).toEqual({ latitude: 34.96714, longitude: 135.77267, source: "lookup" });

    const nishiki = detail.items.find((i) => i.title === "Nishiki Market")!;
    expect(nishiki.mapUrl).toBe("https://maps.apple.com/?ll=35.00500,135.76490");
    expect(nishiki.coordinates).toEqual({ latitude: 35.005, longitude: 135.7649, source: "map_link" });
  });

  it("denies non-allowlisted users with 403, unauthorized trips with 404, and invalid payloads with 422", async () => {
    const { source } = await seedRichSourceTrip();

    // Non-allowlisted editor on source trip gets 403
    session.actor = nonAllowlistedEditor;
    const nonOwnerRes = await duplicatePlacesRoute.POST(
      req("POST", `/api/trips/${source.id}/duplicate-places`, {
        title: "Blocked Copy",
        destination: "Kyoto, Japan",
        startDate: "2027-04-01",
        endDate: "2027-04-03",
        timeZone: "Asia/Tokyo",
      }),
      { params: Promise.resolve({ tripId: source.id }) },
    );
    expect(nonOwnerRes.status).toBe(403);

    // Allowlisted owner who has no read access on source gets 404
    session.actor = owner;
    const strangersTrip = await createTrip(testDb(), sharedOwner, { ...tripInput, title: "Private Mina" }, NOW);
    const noReadRes = await duplicatePlacesRoute.POST(
      req("POST", `/api/trips/${strangersTrip.id}/duplicate-places`, {
        title: "Sneaky Copy",
        destination: "Tokyo, Japan",
        startDate: "2027-04-01",
        endDate: "2027-04-03",
        timeZone: "Asia/Tokyo",
      }),
      { params: Promise.resolve({ tripId: strangersTrip.id }) },
    );
    expect(noReadRes.status).toBe(404);

    // Unrelated stranger gets 403 (not allowlisted) or 404
    session.actor = stranger;
    const strangerRes = await duplicatePlacesRoute.POST(
      req("POST", `/api/trips/${source.id}/duplicate-places`, {
        title: "Stranger Copy",
        destination: "Tokyo, Japan",
        startDate: "2027-04-01",
        endDate: "2027-04-03",
        timeZone: "Asia/Tokyo",
      }),
      { params: Promise.resolve({ tripId: source.id }) },
    );
    expect(strangerRes.status).toBe(403);

    // Reversed date range -> 422
    session.actor = owner;
    const badDatesRes = await duplicatePlacesRoute.POST(
      req("POST", `/api/trips/${source.id}/duplicate-places`, {
        title: "Bad dates",
        destination: "Tokyo, Japan",
        startDate: "2027-04-10",
        endDate: "2027-04-03",
        timeZone: "Asia/Tokyo",
      }),
      { params: Promise.resolve({ tripId: source.id }) },
    );
    expect(badDatesRes.status).toBe(422);
  });
});

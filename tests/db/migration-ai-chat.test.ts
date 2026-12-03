import { beforeEach, describe, expect, it } from "vitest";
import { sql, type Kysely } from "kysely";
import * as m0015 from "../../db/migrations/0015_ai_chat";
import * as m0020 from "../../db/migrations/0020_ai_background_runs";
import { createTrip } from "@/server/modules/trips/trips.service";
import { makeActor, NOW, reset, testDb, tripInput } from "./helpers";

async function tableExists(name: string): Promise<boolean> {
  const row = await sql<{ exists: boolean }>`
    select exists (
      select 1 from information_schema.tables where table_schema = 'public' and table_name = ${name}
    ) as exists
  `.execute(testDb());
  return row.rows[0]?.exists === true;
}

describe("0015_ai_chat migration", () => {
  beforeEach(async () => {
    await reset();
  });

  it("drops the legacy oauth tables and creates trip_chat_messages and trip_proposals", async () => {
    expect(await tableExists("trip_chat_messages")).toBe(true);
    expect(await tableExists("trip_proposals")).toBe(true);
    for (const legacy of ["oauth_tokens", "oauth_codes", "oauth_grants", "oauth_clients"]) {
      expect(await tableExists(legacy)).toBe(false);
    }
  });

  it("enforces role, status, and text length check constraints", async () => {
    const owner = await makeActor("owner@example.com", "Link");
    const trip = await createTrip(testDb(), owner, tripInput, NOW);

    await expect(
      sql`insert into trip_chat_messages (trip_id, user_id, role, content) values (${trip.id}, ${owner.userId}, 'system', 'hello')`.execute(
        testDb(),
      ),
    ).rejects.toMatchObject({ code: "23514" });

    await expect(
      testDb()
        .insertInto("trip_chat_messages")
        .values({ trip_id: trip.id, user_id: owner.userId, role: "user", content: "x".repeat(20001) })
        .execute(),
    ).rejects.toMatchObject({ code: "23514" });

    const msg = await testDb()
      .insertInto("trip_chat_messages")
      .values({
        trip_id: trip.id,
        user_id: owner.userId,
        role: "assistant",
        content: "x".repeat(20000),
        metadata_json: JSON.stringify({ kind: "proposal" }),
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    expect(msg.role).toBe("assistant");
    expect(msg.metadata_json).toEqual({ kind: "proposal" });

    await expect(
      sql`insert into trip_proposals (trip_id, status, summary, ops_json) values (${trip.id}, 'expired', 'Add day 1', '[]'::jsonb)`.execute(
        testDb(),
      ),
    ).rejects.toMatchObject({ code: "23514" });

    await expect(
      testDb()
        .insertInto("trip_proposals")
        .values({
          trip_id: trip.id,
          created_by_user_id: owner.userId,
          message_id: msg.id,
          summary: "s".repeat(301),
          ops_json: JSON.stringify([]),
        })
        .execute(),
    ).rejects.toMatchObject({ code: "23514" });

    const proposal = await testDb()
      .insertInto("trip_proposals")
      .values({
        trip_id: trip.id,
        created_by_user_id: owner.userId,
        message_id: msg.id,
        summary: "s".repeat(300),
        ops_json: JSON.stringify([{ opId: "op-1", opStatus: "pending" }]),
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    expect(proposal.status).toBe("pending");
    expect(proposal.resolved_at).toBeNull();
  });

  it("cascades on trip delete and sets null on user or message delete", async () => {
    const owner = await makeActor("owner@example.com", "Link");
    const author = await makeActor("author@example.com", "Sam");
    const trip = await createTrip(testDb(), owner, tripInput, NOW);

    const msg = await testDb()
      .insertInto("trip_chat_messages")
      .values({ trip_id: trip.id, user_id: author.userId, role: "user", content: "Plan day 1" })
      .returning(["id"])
      .executeTakeFirstOrThrow();

    const proposal = await testDb()
      .insertInto("trip_proposals")
      .values({
        trip_id: trip.id,
        created_by_user_id: author.userId,
        message_id: msg.id,
        summary: "Day 1 plan",
        ops_json: JSON.stringify([]),
      })
      .returning(["id"])
      .executeTakeFirstOrThrow();

    // Deleting the authoring user sets user_id and created_by_user_id to null without deleting rows.
    await testDb().deleteFrom("User").where("id", "=", author.userId).execute();
    const afterUserDeleteMsg = await testDb()
      .selectFrom("trip_chat_messages")
      .select(["id", "user_id"])
      .where("id", "=", msg.id)
      .executeTakeFirstOrThrow();
    expect(afterUserDeleteMsg.user_id).toBeNull();

    const afterUserDeleteProp = await testDb()
      .selectFrom("trip_proposals")
      .select(["id", "created_by_user_id", "message_id"])
      .where("id", "=", proposal.id)
      .executeTakeFirstOrThrow();
    expect(afterUserDeleteProp.created_by_user_id).toBeNull();
    expect(afterUserDeleteProp.message_id).toBe(msg.id);

    // Deleting the linked message sets proposal.message_id to null.
    await testDb().deleteFrom("trip_chat_messages").where("id", "=", msg.id).execute();
    const afterMsgDeleteProp = await testDb()
      .selectFrom("trip_proposals")
      .select(["id", "message_id"])
      .where("id", "=", proposal.id)
      .executeTakeFirstOrThrow();
    expect(afterMsgDeleteProp.message_id).toBeNull();

    // Deleting the trip cascades to both messages and proposals.
    await testDb()
      .insertInto("trip_chat_messages")
      .values({ trip_id: trip.id, user_id: owner.userId, role: "assistant", content: "Updated plan" })
      .execute();
    await testDb().deleteFrom("trips").where("id", "=", trip.id).execute();

    expect(await testDb().selectFrom("trip_chat_messages").select("id").execute()).toEqual([]);
    expect(await testDb().selectFrom("trip_proposals").select("id").execute()).toEqual([]);
  });

  it("reverses cleanly via down() and reapplies cleanly via up()", async () => {
    // Step down dependent 0020_ai_background_runs first, then restore both.
    const rawDb = testDb() as unknown as Kysely<unknown>;
    await m0020.down(rawDb);
    await m0015.down(rawDb);
    try {
      expect(await tableExists("trip_chat_messages")).toBe(false);
      expect(await tableExists("trip_proposals")).toBe(false);
      for (const legacy of ["oauth_tokens", "oauth_codes", "oauth_grants", "oauth_clients"]) {
        expect(await tableExists(legacy)).toBe(true);
      }
    } finally {
      await m0015.up(rawDb);
      await m0020.up(rawDb);
    }
    expect(await tableExists("trip_chat_messages")).toBe(true);
    expect(await tableExists("trip_proposals")).toBe(true);
    for (const legacy of ["oauth_tokens", "oauth_codes", "oauth_grants", "oauth_clients"]) {
      expect(await tableExists(legacy)).toBe(false);
    }
  });
});

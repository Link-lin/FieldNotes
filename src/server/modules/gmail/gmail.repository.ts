import "server-only";
import type { Kysely, Transaction } from "kysely";
import type { DB, UserGmailConnectionRow } from "@/server/core/db/schema";

type Conn = Kysely<DB> | Transaction<DB>;

export async function findGmailConnection(db: Conn, userId: string): Promise<UserGmailConnectionRow | undefined> {
  return db.selectFrom("user_gmail_connections").selectAll().where("user_id", "=", userId).executeTakeFirst();
}

export async function upsertGmailConnection(
  db: Kysely<DB>,
  values: {
    userId: string;
    gmailEmail: string;
    accessTokenEnc: string;
    refreshTokenEnc: string;
    accessExpiresAt: Date;
    connectedAt: Date;
  },
): Promise<UserGmailConnectionRow> {
  return db
    .insertInto("user_gmail_connections")
    .values({
      user_id: values.userId,
      gmail_email: values.gmailEmail,
      access_token_enc: values.accessTokenEnc,
      refresh_token_enc: values.refreshTokenEnc,
      access_expires_at: values.accessExpiresAt,
      status: "active",
      connected_at: values.connectedAt,
      last_used_at: null,
    })
    .onConflict((oc) =>
      oc.column("user_id").doUpdateSet({
        gmail_email: values.gmailEmail,
        access_token_enc: values.accessTokenEnc,
        refresh_token_enc: values.refreshTokenEnc,
        access_expires_at: values.accessExpiresAt,
        status: "active",
        connected_at: values.connectedAt,
      }),
    )
    .returningAll()
    .executeTakeFirstOrThrow();
}

export async function updateGmailAccessToken(
  db: Kysely<DB>,
  userId: string,
  values: {
    accessTokenEnc: string;
    accessExpiresAt: Date;
    refreshTokenEnc?: string;
  },
): Promise<void> {
  await db
    .updateTable("user_gmail_connections")
    .set({
      access_token_enc: values.accessTokenEnc,
      access_expires_at: values.accessExpiresAt,
      status: "active",
      ...(values.refreshTokenEnc ? { refresh_token_enc: values.refreshTokenEnc } : {}),
    })
    .where("user_id", "=", userId)
    .execute();
}

export async function markGmailConnectionExpired(db: Kysely<DB>, userId: string): Promise<void> {
  await db
    .updateTable("user_gmail_connections")
    .set({
      status: "expired",
      access_token_enc: "",
      access_expires_at: new Date(0),
    })
    .where("user_id", "=", userId)
    .execute();
}

export async function touchGmailLastUsed(db: Kysely<DB>, userId: string, at: Date): Promise<void> {
  await db.updateTable("user_gmail_connections").set({ last_used_at: at }).where("user_id", "=", userId).execute();
}

export async function deleteGmailConnection(db: Kysely<DB>, userId: string): Promise<void> {
  await db.deleteFrom("user_gmail_connections").where("user_id", "=", userId).execute();
}

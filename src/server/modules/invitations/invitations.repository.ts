import "server-only";
import type { Kysely, Selectable, Transaction } from "kysely";
import type { DB, TripViewersTable } from "@/server/core/db/schema";
import type { Role } from "@/shared/dto";
import { emailKey } from "@/shared/email";

type Conn = Kysely<DB> | Transaction<DB>;
export type InvitationRow = Selectable<TripViewersTable>;

export const tripInvitations = (
  db: Conn,
  tripId: string,
): Promise<Array<InvitationRow & { joined_name: string | null }>> =>
  db
    .selectFrom("trip_viewers")
    .leftJoin("User", "User.id", "trip_viewers.viewer_user_id")
    .selectAll("trip_viewers")
    .select("User.name as joined_name")
    .where("trip_viewers.trip_id", "=", tripId)
    .orderBy("trip_viewers.created_at")
    .orderBy("trip_viewers.id")
    .execute();

export async function invitationForEmail(
  tx: Transaction<DB>,
  tripId: string,
  email: string,
): Promise<InvitationRow | undefined> {
  const key = emailKey(email);
  const rows = (
    await tx
      .selectFrom("trip_viewers")
      .selectAll()
      .where("trip_id", "=", tripId)
      .orderBy("created_at")
      .orderBy("id")
      .forUpdate()
      .execute()
  ).filter((r) => r.invitee_email_normalized !== null && emailKey(r.invitee_email_normalized) === key);
  return rows.find((r) => r.status === "accepted") ?? rows[0];
}

const insertViewer = (tx: Transaction<DB>, values: Record<string, unknown>): Promise<InvitationRow> =>
  tx
    .insertInto("trip_viewers")
    .values(values as never)
    .returningAll()
    .executeTakeFirstOrThrow();

export const insertInvitation = (
  tx: Transaction<DB>,
  trip_id: string,
  invitee_email_normalized: string,
  role: Role,
  invitation_token_hash: Buffer,
  expires_at: Date,
) =>
  insertViewer(tx, { trip_id, invitee_email_normalized, role, status: "pending", invitation_token_hash, expires_at });

export const insertLinkInvitation = (
  tx: Transaction<DB>,
  trip_id: string,
  label: string,
  role: Role,
  invitation_token_hash: Buffer,
  expires_at: Date,
) => insertViewer(tx, { trip_id, label, role, status: "pending", invitation_token_hash, expires_at });

export const reissueInvitation = (
  tx: Transaction<DB>,
  id: string,
  role: Role,
  invitation_token_hash: Buffer,
  expires_at: Date,
  now: Date,
) =>
  tx
    .updateTable("trip_viewers")
    .set({
      role,
      status: "pending",
      invitation_token_hash,
      expires_at,
      viewer_user_id: null,
      accepted_at: null,
      revoked_at: null,
      updated_at: now,
    })
    .where("id", "=", id)
    .returningAll()
    .executeTakeFirstOrThrow();

export const invitationForUpdate = (tx: Transaction<DB>, tripId: string, id: string) =>
  tx
    .selectFrom("trip_viewers")
    .selectAll()
    .where("id", "=", id)
    .where("trip_id", "=", tripId)
    .forUpdate()
    .executeTakeFirst();

export const setInvitationRole = (tx: Transaction<DB>, id: string, role: Role) =>
  tx.updateTable("trip_viewers").set({ role }).where("id", "=", id).returningAll().executeTakeFirstOrThrow();

export async function revokeInvitationRow(
  tx: Transaction<DB>,
  tripId: string,
  id: string,
  now: Date,
): Promise<boolean> {
  const row = await tx
    .selectFrom("trip_viewers")
    .select(["id", "status"])
    .where("id", "=", id)
    .where("trip_id", "=", tripId)
    .forUpdate()
    .executeTakeFirst();
  if (!row) return false;
  if (row.status !== "revoked")
    await tx
      .updateTable("trip_viewers")
      .set({ status: "revoked", invitation_token_hash: null, revoked_at: now, updated_at: now })
      .where("id", "=", id)
      .execute();
  return true;
}

export function invitationByHash(db: Conn, hash: Buffer, lock = false) {
  let q = db.selectFrom("trip_viewers").selectAll().where("invitation_token_hash", "=", hash);
  if (lock) q = q.forUpdate();
  return q.executeTakeFirst();
}

export const markAccepted = (tx: Transaction<DB>, id: string, userId: string, now: Date) =>
  tx
    .updateTable("trip_viewers")
    .set({ status: "accepted", viewer_user_id: userId, accepted_at: now, updated_at: now })
    .where("id", "=", id)
    .where("status", "=", "pending")
    .execute()
    .then(() => undefined);

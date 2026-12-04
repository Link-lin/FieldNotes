import "server-only";
import type { Kysely, Transaction } from "kysely";
import { requireTripOwner } from "@/server/auth/access";
import type { Actor } from "@/server/auth/actor";
import type { DB, TripRow } from "@/server/core/db/schema";
import { appOrigin, ownerEmails } from "@/server/core/env";
import { HttpError, invalid } from "@/server/core/http/errors";
import { isUuid } from "@/server/core/http/request";
import { mailConfigured, sendMail } from "@/server/core/mail";
import type { InvitationDelivery, InvitationDTO, InvitationLinkDTO, Role } from "@/shared/dto";
import { emailKey } from "@/shared/email";
import { invitationEmail } from "./invitations.email";
import { invitationDto } from "./invitations.mapper";
import * as repo from "./invitations.repository";
import * as rules from "./invitations.rules";

export const EMAIL_COOLDOWN_MS = 60_000;
const invErr = (status: number, code: string, msg: string) => new HttpError(status, code, msg);
const conflict = (code: string, msg: string) => new HttpError(409, code, msg);
const MSG = {
  invalid: "This invitation link isn't valid any more. Ask the person who shared the trip for a new link.",
  accepted:
    "This person already has access. Change their role in the list below, or revoke their access first to send a new link.",
  recent:
    "A link was just sent to this person. Wait a minute before sending another, so the link in their email keeps working. To change what they can do, use their role in the list.",
  byEmail: "This invitation was made for an email address. Send it to that address again.",
  wrongAccount: "This invitation is for a different Google account. Switch to the account it was sent to.",
} as const;
export const invalidInvitation = () => invErr(404, "invitation_invalid", MSG.invalid);

type TokenInfo = { token: string; hash: Buffer; expiresAt: Date };
const makeToken = (now: Date): TokenInfo => {
  const token = rules.newInvitationToken();
  return {
    token,
    hash: rules.hashInvitationToken(token),
    expiresAt: new Date(now.getTime() + rules.INVITATION_TTL_MS),
  };
};
const linkDto = (
  row: repo.InvitationRow,
  t: TokenInfo,
  now: Date,
  delivery: InvitationDelivery = "off",
): InvitationLinkDTO => ({
  invitationId: row.id,
  invitationUrl: `${appOrigin()}/invite#${t.token}`,
  expiresAt: t.expiresAt.toISOString(),
  invitation: invitationDto(row, now),
  delivery,
});

const withInv = <T>(
  db: Kysely<DB>,
  actor: Actor,
  tripId: string,
  invitationId: string,
  fn: (tx: Transaction<DB>, trip: TripRow, row: repo.InvitationRow) => Promise<T>,
) =>
  db.transaction().execute(async (tx) => {
    const { trip } = await requireTripOwner(tx, actor, tripId, true);
    const row = isUuid(invitationId) ? await repo.invitationForUpdate(tx, tripId, invitationId) : undefined;
    if (!row) throw invErr(404, "not_found", "That invitation doesn't exist.");
    return fn(tx, trip, row);
  });

/** ACCESS-11: the owners' list of the people a trip is shared with and their invitations, oldest first. */
export async function listInvitations(db: Kysely<DB>, actor: Actor, tripId: string, now = new Date()) {
  await requireTripOwner(db, actor, tripId);
  return (await repo.tripInvitations(db, tripId)).map((r) => invitationDto(r, now));
}

/** ACCESS-3/6: create or reissue an email invitation with optional email delivery after commit. */
export async function createInvitation(
  db: Kysely<DB>,
  actor: Actor,
  tripId: string,
  email: string,
  now = new Date(),
  role: Role = "viewer",
): Promise<InvitationLinkDTO> {
  const t = makeToken(now);
  const { row, tripTitle } = await db.transaction().execute(async (tx) => {
    const { trip } = await requireTripOwner(tx, actor, tripId, true);
    if (actor.email !== null && emailKey(email) === emailKey(actor.email))
      throw invalid(
        [{ path: "email", code: "own_email", message: "That's your own email. You already own this trip." }],
        "You can't invite yourself.",
      );
    const existing = await repo.invitationForEmail(tx, tripId, email);
    if (existing?.status === "accepted") throw conflict("invitation_accepted", MSG.accepted);
    const elapsed = existing ? now.getTime() - existing.updated_at.getTime() : -1;
    if (mailConfigured() && existing?.status === "pending" && elapsed >= 0 && elapsed < EMAIL_COOLDOWN_MS)
      throw invErr(429, "invitation_recent", MSG.recent);
    const saved = existing
      ? await repo.reissueInvitation(tx, existing.id, role, t.hash, t.expiresAt, now)
      : await repo.insertInvitation(tx, tripId, email, role, t.hash, t.expiresAt);
    return { row: saved, tripTitle: trip.title };
  });

  const to = row.invitee_email_normalized ?? email;
  let delivery: InvitationDelivery = "off";
  if (mailConfigured()) {
    try {
      const sender = await db.selectFrom("User").select("name").where("id", "=", actor.userId).executeTakeFirst();
      const inviterName = sender?.name?.trim() || actor.email || "Someone";
      const mail = invitationEmail({
        tripTitle,
        inviterName,
        inviteeEmail: to,
        role: row.role,
        url: `${appOrigin()}/invite#${t.token}`,
        expiresAt: t.expiresAt,
      });
      await sendMail({ to, replyTo: actor.email ?? undefined, ...mail });
      delivery = "sent";
    } catch (e) {
      const code = typeof (e as { code?: unknown })?.code === "string" ? ` ${(e as { code: string }).code}` : "";
      console.error(`[mail] ${e instanceof Error ? e.name : "Unknown error"}${code}`);
      delivery = "failed";
    }
  }
  return linkDto(row, t, now, delivery);
}

/** ACCESS-3: invite someone by single-use link without sending an email. */
export const createLinkInvitation = (
  db: Kysely<DB>,
  actor: Actor,
  tripId: string,
  label: string,
  now = new Date(),
  role: Role = "viewer",
) =>
  db.transaction().execute(async (tx) => {
    await requireTripOwner(tx, actor, tripId, true);
    const t = makeToken(now);
    return linkDto(await repo.insertLinkInvitation(tx, tripId, label, role, t.hash, t.expiresAt), t, now);
  });

/** ACCESS-3/11: issue a fresh 7-day token for a link-based invitation. */
export const renewInvitation = (db: Kysely<DB>, actor: Actor, tripId: string, invitationId: string, now = new Date()) =>
  withInv(db, actor, tripId, invitationId, async (tx, _trip, row) => {
    if (row.invitee_email_normalized !== null) throw conflict("invitation_by_email", MSG.byEmail);
    if (row.status === "accepted") throw conflict("invitation_accepted", MSG.accepted);
    const t = makeToken(now);
    return linkDto(await repo.reissueInvitation(tx, row.id, row.role, t.hash, t.expiresAt, now), t, now);
  });

async function requireAnotherOwner(tx: Transaction<DB>, trip: TripRow, leaving: repo.InvitationRow): Promise<void> {
  if (leaving.status !== "accepted" || leaving.role !== "owner") return;
  const other = await tx
    .selectFrom("trip_viewers")
    .select("id")
    .where("trip_id", "=", trip.id)
    .where("status", "=", "accepted")
    .where("role", "=", "owner")
    .where("id", "<>", leaving.id)
    .executeTakeFirst();
  if (other) return;
  const creator = trip.owner_user_id
    ? await tx.selectFrom("User").select("email").where("id", "=", trip.owner_user_id).executeTakeFirst()
    : undefined;
  if (creator?.email && ownerEmails().has(emailKey(creator.email))) return;
  throw conflict("last_owner", "This is the trip's only owner. Make someone else an owner first, or delete the trip.");
}

/** ACCESS-5: an owner changes what a pending or accepted person may do. */
export const updateInvitationRole = (
  db: Kysely<DB>,
  actor: Actor,
  tripId: string,
  invId: string,
  role: Role,
  now = new Date(),
): Promise<InvitationDTO> =>
  withInv(db, actor, tripId, invId, async (tx, trip, row) => {
    if (row.status === "revoked")
      throw conflict("invitation_revoked", "This person's access was revoked. Create a new link to invite them again.");
    if (role !== "owner") await requireAnotherOwner(tx, trip, row);
    return invitationDto(await repo.setInvitationRole(tx, row.id, role), now);
  });

/** ACCESS-6: revoke a pending or accepted entry. */
export const revokeInvitation = (db: Kysely<DB>, actor: Actor, tripId: string, invId: string, now = new Date()) =>
  withInv(db, actor, tripId, invId, async (tx, trip, row) => {
    await requireAnotherOwner(tx, trip, row);
    await repo.revokeInvitationRow(tx, tripId, row.id, now);
  });

/** Staging (no session needed): validate token and return its hash for the staging cookie. */
export async function stageInvitation(db: Kysely<DB>, token: string, now = new Date()): Promise<Buffer> {
  const hash = rules.isInvitationToken(token) ? rules.hashInvitationToken(token) : null;
  const row = hash ? await repo.invitationByHash(db, hash) : undefined;
  if (!hash || !row || rules.invitationStatus(row, now) === "expired") throw invalidInvitation();
  return hash;
}

/** ACCESS-4: bind a staged invitation to the signed-in account when its email matches. */
export async function acceptInvitation(
  db: Kysely<DB>,
  actor: Actor,
  hash: Buffer | null,
  now = new Date(),
): Promise<{ tripId: string }> {
  if (!hash) throw invalidInvitation();
  return db.transaction().execute(async (tx) => {
    const row = await repo.invitationByHash(tx, hash, true);
    if (!row) throw invalidInvitation();
    if (row.status === "accepted") {
      if (row.viewer_user_id === actor.userId) return { tripId: row.trip_id };
      throw invalidInvitation();
    }
    if (rules.invitationStatus(row, now) !== "pending") throw invalidInvitation();
    const wrong =
      row.invitee_email_normalized !== null &&
      (!actor.email || emailKey(row.invitee_email_normalized) !== emailKey(actor.email));
    if (wrong) throw invErr(403, "invitation_wrong_account", MSG.wrongAccount);
    await repo.markAccepted(tx, row.id, actor.userId, now);
    return { tripId: row.trip_id };
  });
}

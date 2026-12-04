import "server-only";
import type { Kysely } from "kysely";
import type { Actor } from "@/server/auth/actor";
import type { Conn } from "@/server/core/db/client";
import type { DB } from "@/server/core/db/schema";
import { ownerEmails } from "@/server/core/env";
import { HttpError, invalid } from "@/server/core/http/errors";
import { mailConfigured } from "@/server/core/mail";
import { abortLiveDraftRunsForUser } from "@/server/modules/ai/draft-run-manager";
import { findGmailConnection } from "@/server/modules/gmail/gmail.repository";
import { revokeGmailTokensBestEffort } from "@/server/modules/gmail/gmail.service";
import { deleteTripRow } from "@/server/modules/trips/trips.repository";
import type { AccountPreferencesDTO, FieldError, OwnedTripDTO } from "@/shared/dto";
import { emailKey } from "@/shared/email";
import type { AccountPreferencesPatch } from "@/shared/schemas";
import { parseTheme, type Theme } from "@/shared/theme";
import { ownedTripDto } from "./account.mapper";
import * as repo from "./account.repository";
import { successionOrder, type Person } from "./account.rules";

/** What the person chose for one trip they own. */
export type TripDecision =
  | { tripId: string; action: "keep" }
  | { tripId: string; action: "delete" }
  | { tripId: string; action: "transfer"; personId: string };

type Plan = { trip: repo.OwnedTripRow; people: Person[]; otherOwners: string[] };

async function plans(db: Conn, actor: Actor, lock: boolean): Promise<Plan[]> {
  const trips = await repo.ownedTripRows(db, actor.userId, lock);
  const accepted = await repo.acceptedPeople(
    db,
    trips.map((t) => t.id),
    actor.userId,
  );
  const allowlist = ownerEmails();
  return trips.map((trip) => {
    const people = successionOrder(accepted.filter((p) => p.tripId === trip.id));
    const owners = people.filter((p) => p.role === "owner").map((p) => p.name);
    const creatorStays =
      trip.owner_user_id !== null &&
      trip.owner_user_id !== actor.userId &&
      trip.creator_email !== null &&
      allowlist.has(emailKey(trip.creator_email));
    return {
      trip,
      people,
      otherOwners: creatorStays ? [trip.creator_name?.trim() || trip.creator_email!, ...owners] : owners,
    };
  });
}

const personErr = (tripId: string, title: string): FieldError => ({
  path: `trips.${tripId}`,
  code: "person_unavailable",
  message: `That person is no longer on “${title}”. Choose someone else.`,
});
const unauthenticated = () => new HttpError(401, "unauthenticated", "Sign in to continue.");
const preferencesDto = (row: repo.UserPreferencesRow): AccountPreferencesDTO => ({
  bookingRemindersEnabled: row.booking_reminders_enabled,
  reminderLeadDays: row.reminder_lead_days,
  emailAvailable: Boolean(row.email?.trim()),
  mailConfigured: mailConfigured(),
});

/** ACCESS-10: the trips the person owns, for choosing what happens to each when they delete their account. */
export async function listOwnedTrips(db: Kysely<DB>, actor: Actor): Promise<OwnedTripDTO[]> {
  return (await plans(db, actor, false)).map(ownedTripDto);
}

/** THEME-1: the person's saved theme, falling back to Instrument if the row is missing. */
export const getAccountTheme = async (db: Kysely<DB>, userId: string): Promise<Theme> =>
  parseTheme(await repo.readUserTheme(db, userId));

/** THEME-3: saves the caller's chosen theme on their own User row. */
export async function setAccountTheme(db: Kysely<DB>, actor: Actor, theme: Theme): Promise<{ theme: Theme }> {
  const saved = await repo.writeUserTheme(db, actor.userId, theme);
  if (!saved) throw unauthenticated();
  return { theme: saved };
}

/** BOOK-5: reads the signed-in user's booking reminder preferences and mail/email availability. */
export async function getAccountPreferences(db: Kysely<DB>, actor: Actor): Promise<AccountPreferencesDTO> {
  const row = await repo.readUserPreferences(db, actor.userId);
  if (!row) throw unauthenticated();
  return preferencesDto(row);
}

/** BOOK-5: updates the signed-in user's booking reminder toggle and/or lead-time days (1, 3, or 7). */
export async function updateAccountPreferences(db: Kysely<DB>, actor: Actor, patch: AccountPreferencesPatch) {
  const row = await repo.writeUserPreferences(db, actor.userId, patch);
  if (!row) throw unauthenticated();
  return preferencesDto(row);
}

/** ACCESS-10: delete the account after settling every owned trip (keeping/transferring/deleting safely under locks). */
export async function deleteAccount(db: Kysely<DB>, actor: Actor, decisions: TripDecision[] = []): Promise<void> {
  const gmailToRevoke = await db.transaction().execute(async (tx) => {
    if (!(await repo.lockUserForDeletion(tx, actor.userId))) return null;
    const owned = await plans(tx, actor, true);
    const choices = new Map(decisions.map((d) => [d.tripId, d]));
    const outOfDate: FieldError[] = [];
    const promote: Array<{ grantId: string; userId: string; title: string; tripId: string }> = [];
    const [remove, undecided] = [[] as string[], [] as repo.OwnedTripRow[]];

    for (const id of choices.keys())
      if (!owned.some((p) => p.trip.id === id))
        outOfDate.push({ path: `trips.${id}`, code: "not_owned", message: "You don't own that trip any more." });

    for (const { trip, people, otherOwners } of owned) {
      const choice = choices.get(trip.id);
      if (choice?.action === "delete") remove.push(trip.id);
      else if (choice?.action === "keep") {
        if (!otherOwners.length) undecided.push(trip);
      } else if (choice?.action === "transfer") {
        const person = people.find((p) => p.id === choice.personId);
        if (!person) outOfDate.push(personErr(trip.id, trip.title));
        else if (person.role !== "owner")
          promote.push({ grantId: person.id, userId: person.userId, title: trip.title, tripId: trip.id });
      } else if (!otherOwners.length) {
        if (people.length) undecided.push(trip);
        else remove.push(trip.id);
      }
    }

    if (outOfDate.length) throw invalid(outOfDate, "Some of your choices are out of date. Review them and try again.");
    if (undecided.length) {
      const titles = undecided.map((t) => `“${t.title}”`).join(", ");
      const msg =
        undecided.length === 1
          ? `Choose a new owner for ${titles}, or delete it, before deleting your account.`
          : `Choose a new owner for each of these trips, or delete them, before deleting your account: ${titles}.`;
      const fields = undecided.map((t) => ({
        path: `trips.${t.id}`,
        code: "decision_needed",
        message: "Choose a new owner, or delete this trip.",
      }));
      throw new HttpError(409, "account_decision_needed", msg, fields);
    }

    for (const p of promote.sort((a, b) => (a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0)))
      if (!(await repo.promoteToOwner(tx, p.grantId, p.userId)))
        throw invalid(
          [personErr(p.tripId, p.title)],
          "Some of your choices are out of date. Review them and try again.",
        );
    const gmailRow = await findGmailConnection(tx, actor.userId);
    for (const id of remove) await deleteTripRow(tx, id);
    await tx.deleteFrom("User").where("id", "=", actor.userId).execute();
    return gmailRow ?? null;
  });

  abortLiveDraftRunsForUser(actor.userId, true);
  if (gmailToRevoke) await revokeGmailTokensBestEffort(gmailToRevoke);
}

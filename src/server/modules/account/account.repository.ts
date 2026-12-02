import "server-only";
import type { Kysely, Transaction } from "kysely";
import type { DB } from "@/server/core/db/schema";
import type { ReminderLeadDays, Role } from "@/shared/dto";
import type { Theme } from "@/shared/theme";
import type { Person } from "./account.rules";

type Conn = Kysely<DB> | Transaction<DB>;

export type OwnedTripRow = {
  id: string;
  title: string;
  start_date: string;
  end_date: string;
  owner_user_id: string | null;
  creator_name: string | null;
  creator_email: string | null;
};

/**
 * The trips a person owns: those they created, and those where they hold an accepted owner grant. Pass
 * lock=true inside a transaction to lock them, in start-date order, so the choices made about them cannot
 * race another owner's change.
 */
export async function ownedTripRows(db: Conn, userId: string, lock = false): Promise<OwnedTripRow[]> {
  let q = db
    .selectFrom("trips")
    .leftJoin("User as creator", "creator.id", "trips.owner_user_id")
    .select([
      "trips.id",
      "trips.title",
      "trips.start_date",
      "trips.end_date",
      "trips.owner_user_id",
      "creator.name as creator_name",
      "creator.email as creator_email",
    ])
    .where((eb) =>
      eb.or([
        eb("trips.owner_user_id", "=", userId),
        eb.exists(
          eb
            .selectFrom("trip_viewers")
            .select("trip_viewers.id")
            .whereRef("trip_viewers.trip_id", "=", "trips.id")
            .where("trip_viewers.viewer_user_id", "=", userId)
            .where("trip_viewers.status", "=", "accepted")
            .where("trip_viewers.role", "=", "owner"),
        ),
      ]),
    )
    .orderBy("trips.start_date")
    .orderBy("trips.id");
  if (lock) q = q.forUpdate("trips");
  return q.execute();
}

/**
 * Locks the account's own row. Creating a trip for them (through its foreign key) and being made an owner
 * (see `promoteToOwner`) both need a lock on this row that conflicts with this one, so nothing can be handed to
 * an account while it is being deleted, and a deletion waits for what is already in flight. False if the
 * account is already gone.
 */
export async function lockUserForDeletion(tx: Transaction<DB>, userId: string): Promise<boolean> {
  return Boolean(await tx.selectFrom("User").select("id").where("id", "=", userId).forUpdate().executeTakeFirst());
}

/**
 * Makes an accepted person an owner: share-locks their account row, so they can't finish deleting their account
 * between now and commit, and changes the grant only while it is still theirs and accepted. False if it isn't.
 */
export async function promoteToOwner(tx: Transaction<DB>, grantId: string, userId: string): Promise<boolean> {
  await tx.selectFrom("User").select("id").where("id", "=", userId).forShare().execute();
  const row = await tx
    .updateTable("trip_viewers")
    .set({ role: "owner" })
    .where("id", "=", grantId)
    .where("viewer_user_id", "=", userId)
    .where("status", "=", "accepted")
    .returning("id")
    .executeTakeFirst();
  return Boolean(row);
}

/** The accepted grants on these trips other than the given account's, with who and since when. */
export async function acceptedPeople(
  db: Conn,
  tripIds: string[],
  exceptUserId: string,
): Promise<Array<Person & { tripId: string }>> {
  if (!tripIds.length) return [];
  const rows = await db
    .selectFrom("trip_viewers")
    .select(["id", "trip_id", "invitee_email_normalized", "label", "viewer_user_id", "role", "accepted_at"])
    .where("trip_id", "in", tripIds)
    .where("status", "=", "accepted")
    .where("viewer_user_id", "<>", exceptUserId)
    .orderBy("accepted_at")
    .orderBy("id")
    .execute();
  // Accepted rows always carry a user and an acceptance time (a table check), which the column types can't say.
  return rows.map((r) => ({
    id: r.id,
    tripId: r.trip_id,
    userId: r.viewer_user_id!,
    name: r.invitee_email_normalized ?? r.label ?? "Someone",
    role: r.role as Role,
    acceptedAt: r.accepted_at!,
  }));
}

/** THEME-1: the account's saved theme, or null if the account no longer exists. */
export async function readUserTheme(db: Conn, userId: string): Promise<Theme | null> {
  const row = await db.selectFrom("User").select("theme").where("id", "=", userId).executeTakeFirst();
  return row ? row.theme : null;
}

/** THEME-3: saves the account's theme and returns it, or null if the account no longer exists. */
export async function writeUserTheme(db: Conn, userId: string, theme: Theme): Promise<Theme | null> {
  const row = await db
    .updateTable("User")
    .set({ theme })
    .where("id", "=", userId)
    .returning("theme")
    .executeTakeFirst();
  return row ? row.theme : null;
}

export type UserPreferencesRow = {
  email: string | null;
  booking_reminders_enabled: boolean;
  reminder_lead_days: ReminderLeadDays;
};

/** BOOK-5: reads the account's booking reminder preferences and email availability. */
export async function readUserPreferences(db: Conn, userId: string): Promise<UserPreferencesRow | null> {
  const row = await db
    .selectFrom("User")
    .select(["email", "booking_reminders_enabled", "reminder_lead_days"])
    .where("id", "=", userId)
    .executeTakeFirst();
  return row ?? null;
}

/** BOOK-5: updates the account's booking reminder preferences and returns the updated row. */
export async function writeUserPreferences(
  db: Conn,
  userId: string,
  patch: { bookingRemindersEnabled?: boolean; reminderLeadDays?: ReminderLeadDays },
): Promise<UserPreferencesRow | null> {
  const row = await db
    .updateTable("User")
    .set({
      ...(patch.bookingRemindersEnabled !== undefined
        ? { booking_reminders_enabled: patch.bookingRemindersEnabled }
        : {}),
      ...(patch.reminderLeadDays !== undefined ? { reminder_lead_days: patch.reminderLeadDays } : {}),
    })
    .where("id", "=", userId)
    .returning(["email", "booking_reminders_enabled", "reminder_lead_days"])
    .executeTakeFirst();
  return row ?? null;
}

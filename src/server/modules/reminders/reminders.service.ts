import "server-only";
import { sql, type Kysely } from "kysely";
import type { DB, ReminderKind } from "@/server/core/db/schema";
import { appOrigin, ownerEmails } from "@/server/core/env";
import { errorTag } from "@/server/core/http/respond";
import { sendMail } from "@/server/core/mail";
import type { ReminderLeadDays } from "@/shared/dto";
import { emailKey } from "@/shared/email";
import { dateInZone, daysBetween } from "@/shared/time";
import { bookingReminderEmail, type ReminderDigestItem } from "./reminders.email";

export type ReminderSweepResult = {
  usersEmailed: number;
  itemsReminded: number;
  failed: number;
};

const KIND_PRIORITY: Record<ReminderKind, number> = {
  overdue: 0,
  due_today: 1,
  upcoming: 2,
};

/**
 * BOOK-6: classifies an item's due date against `today` (computed in the trip's IANA time zone)
 * and the user's `leadDays` preference (1, 3, or 7). Returns null if not yet due for a reminder.
 */
export function classifyBookingReminder(
  dueDate: string,
  today: string,
  leadDays: ReminderLeadDays,
): { kind: ReminderKind; daysUntilDue: number } | null {
  if (today > dueDate) return { kind: "overdue", daysUntilDue: daysBetween(today, dueDate) };
  if (today === dueDate) return { kind: "due_today", daysUntilDue: 0 };
  const daysUntilDue = daysBetween(today, dueDate);
  if (daysUntilDue >= 1 && daysUntilDue <= leadDays) {
    return { kind: "upcoming", daysUntilDue };
  }
  return null;
}

/**
 * BOOK-5, BOOK-6: idempotent booking-due reminder sweep.
 * - Queries opted-in users with a non-null email address.
 * - Includes ONLY live `needs_booking` items with a `booking_due_date` on trips where the user is an
 *   allowlisted creator (`owner_user_id`) or holds an accepted `owner`/`editor` grant (NEVER `viewer`).
 * - Skips `(user_id, item_id, due_date, kind)` tuples already recorded in `booking_reminder_log`.
 * - Sends at most ONE digest email per user with zero notes/prices/addresses/confirmation refs.
 * - Inserts `booking_reminder_log` rows ONLY after `send` succeeds so transient SMTP errors retry cleanly.
 */
const ADVISORY_LOCK_KEY = "field_notes_booking_reminders";

export async function runBookingReminderSweep(
  db: Kysely<DB>,
  options: { now?: Date; send?: typeof sendMail } = {},
): Promise<ReminderSweepResult> {
  const now = options.now ?? new Date();
  const send = options.send ?? sendMail;
  const allowlist = ownerEmails();
  const origin = appOrigin();

  // Pin one session connection so pg_try_advisory_lock and pg_advisory_unlock run on the same backend,
  // preventing overlapping cron triggers from ever double-sending a digest.
  return db.connection().execute(async (conn) => {
    const lockRes = await sql<{ locked: boolean }>`
      select pg_try_advisory_lock(hashtext(${ADVISORY_LOCK_KEY})) as locked
    `.execute(conn);
    if (!lockRes.rows[0]?.locked) {
      return { usersEmailed: 0, itemsReminded: 0, failed: 0 };
    }

    try {
      const users = await conn
        .selectFrom("User")
        .select(["id", "email", "reminder_lead_days"])
        .where("booking_reminders_enabled", "=", true)
        .where("email", "is not", null)
        .execute();

      let usersEmailed = 0;
      let itemsReminded = 0;
      let failed = 0;

      for (const user of users) {
        const email = user.email?.trim();
        if (!email) continue;

        const isAllowlistedOwner = allowlist.has(emailKey(email));

        // Fetch live `needs_booking` items with a due date on trips this user can edit (owner or editor; never viewer).
        const candidates = await conn
          .selectFrom("plan_items")
          .innerJoin("trips", "trips.id", "plan_items.trip_id")
          .select([
            "plan_items.id as item_id",
            "plan_items.title as item_title",
            "plan_items.booking_due_date as due_date",
            "trips.id as trip_id",
            "trips.title as trip_title",
            "trips.time_zone as time_zone",
          ])
          .where("plan_items.deleted_at", "is", null)
          .where("plan_items.booking_status", "=", "needs_booking")
          .where("plan_items.booking_due_date", "is not", null)
          .where((eb) =>
            eb.or([
              eb.and([eb("trips.owner_user_id", "=", user.id), eb.val(isAllowlistedOwner)]),
              eb.exists(
                eb
                  .selectFrom("trip_viewers")
                  .select("trip_viewers.id")
                  .whereRef("trip_viewers.trip_id", "=", "trips.id")
                  .where("trip_viewers.viewer_user_id", "=", user.id)
                  .where("trip_viewers.status", "=", "accepted")
                  .where("trip_viewers.role", "in", ["owner", "editor"]),
              ),
            ]),
          )
          .execute();

        if (candidates.length === 0) continue;

        type QualifiedItem = ReminderDigestItem & { itemId: string };
        const qualified: QualifiedItem[] = [];
        for (const row of candidates) {
          const dueDate = row.due_date;
          if (!dueDate) continue;
          const today = dateInZone(row.time_zone, now.getTime());
          const classified = classifyBookingReminder(dueDate, today, user.reminder_lead_days);
          if (!classified) continue;
          qualified.push({
            itemId: row.item_id,
            tripId: row.trip_id,
            tripTitle: row.trip_title,
            itemTitle: row.item_title,
            dueDate,
            kind: classified.kind,
            daysUntilDue: classified.daysUntilDue,
            url: `${origin}/trips/${row.trip_id}?view=bookings`,
          });
        }

        if (qualified.length === 0) continue;

        const itemIds = [...new Set(qualified.map((q) => q.itemId))];
        const existingLogs = await conn
          .selectFrom("booking_reminder_log")
          .select(["item_id", "due_date", "kind"])
          .where("user_id", "=", user.id)
          .where("item_id", "in", itemIds)
          .execute();

        const sentKeys = new Set(existingLogs.map((l) => `${l.item_id}\u0000${l.due_date}\u0000${l.kind}`));
        const toSend = qualified
          .filter((q) => !sentKeys.has(`${q.itemId}\u0000${q.dueDate}\u0000${q.kind}`))
          .sort((a, b) => {
            if (KIND_PRIORITY[a.kind] !== KIND_PRIORITY[b.kind]) return KIND_PRIORITY[a.kind] - KIND_PRIORITY[b.kind];
            if (a.dueDate !== b.dueDate) return a.dueDate < b.dueDate ? -1 : 1;
            return a.itemTitle.localeCompare(b.itemTitle);
          });

        if (toSend.length === 0) continue;

        const message = bookingReminderEmail(toSend);
        try {
          await send({
            to: email,
            subject: message.subject,
            text: message.text,
            html: message.html,
          });
        } catch (err) {
          // Never log addresses, subjects, or trip content.
          console.error(`[reminders] ${errorTag(err)}`);
          failed += 1;
          continue;
        }

        await conn
          .insertInto("booking_reminder_log")
          .values(
            toSend.map((item) => ({
              user_id: user.id,
              item_id: item.itemId,
              due_date: item.dueDate,
              kind: item.kind,
              sent_at: now,
            })),
          )
          .onConflict((oc) => oc.columns(["user_id", "item_id", "due_date", "kind"]).doNothing())
          .execute();

        usersEmailed += 1;
        itemsReminded += toSend.length;
      }

      return { usersEmailed, itemsReminded, failed };
    } finally {
      await sql`select pg_advisory_unlock(hashtext(${ADVISORY_LOCK_KEY}))`.execute(conn).catch(() => {});
    }
  });
}

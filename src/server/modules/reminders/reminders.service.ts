import "server-only";
import { sql, type Kysely } from "kysely";
import type { DB, ReminderKind } from "@/server/core/db/schema";
import { appOrigin, ownerEmails } from "@/server/core/env";
import { errorTag } from "@/server/core/http/respond";
import { sendMail } from "@/server/core/mail";
import { inPlan } from "@/server/modules/items/items.repository";
import type { ReminderLeadDays } from "@/shared/dto";
import { emailKey } from "@/shared/email";
import { dateInZone, daysBetween } from "@/shared/time";
import { bookingReminderEmail, type ReminderDigestItem } from "./reminders.email";

export type ReminderSweepResult = { usersEmailed: number; itemsReminded: number; failed: number };
const KIND_PRIORITY: Record<ReminderKind, number> = { overdue: 0, due_today: 1, upcoming: 2 };
const ADVISORY_LOCK_KEY = "field_notes_booking_reminders";

/** BOOK-6: classifies an item's due date against `today` (in trip zone) and the user's `leadDays` preference (1, 3, or 7). */
export function classifyBookingReminder(
  dueDate: string,
  today: string,
  leadDays: ReminderLeadDays,
): { kind: ReminderKind; daysUntilDue: number } | null {
  if (today > dueDate) return { kind: "overdue", daysUntilDue: daysBetween(today, dueDate) };
  if (today === dueDate) return { kind: "due_today", daysUntilDue: 0 };
  const daysUntilDue = daysBetween(today, dueDate);
  return daysUntilDue >= 1 && daysUntilDue <= leadDays ? { kind: "upcoming", daysUntilDue } : null;
}

/** BOOK-5, BOOK-6: idempotent booking-due reminder digest sweep guarded by Postgres advisory lock. */
export async function runBookingReminderSweep(
  db: Kysely<DB>,
  options: { now?: Date; send?: typeof sendMail } = {},
): Promise<ReminderSweepResult> {
  const [now, send, allowlist, origin] = [
    options.now ?? new Date(),
    options.send ?? sendMail,
    ownerEmails(),
    appOrigin(),
  ];

  return db.connection().execute(async (conn) => {
    const lock = await sql<{
      locked: boolean;
    }>`select pg_try_advisory_lock(hashtext(${ADVISORY_LOCK_KEY})) as locked`.execute(conn);
    if (!lock.rows[0]?.locked) return { usersEmailed: 0, itemsReminded: 0, failed: 0 };

    try {
      const users = await conn
        .selectFrom("User")
        .select(["id", "email", "reminder_lead_days"])
        .where("booking_reminders_enabled", "=", true)
        .where("email", "is not", null)
        .execute();
      let [usersEmailed, itemsReminded, failed] = [0, 0, 0];

      for (const user of users) {
        const email = user.email?.trim();
        if (!email) continue;
        const isAllowlistedOwner = allowlist.has(emailKey(email));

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
          .where(inPlan())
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
        if (!candidates.length) continue;

        const qualified = candidates.flatMap((row): Array<ReminderDigestItem & { itemId: string }> => {
          const hit =
            row.due_date &&
            classifyBookingReminder(row.due_date, dateInZone(row.time_zone, now.getTime()), user.reminder_lead_days);
          return hit
            ? [
                {
                  itemId: row.item_id,
                  tripId: row.trip_id,
                  tripTitle: row.trip_title,
                  itemTitle: row.item_title,
                  dueDate: row.due_date!,
                  ...hit,
                  url: `${origin}/trips/${row.trip_id}?view=bookings`,
                },
              ]
            : [];
        });
        if (!qualified.length) continue;

        const sentLogs = await conn
          .selectFrom("booking_reminder_log")
          .select(["item_id", "due_date", "kind"])
          .where("user_id", "=", user.id)
          .where("item_id", "in", [...new Set(qualified.map((q) => q.itemId))])
          .execute();
        const keyOf = (itemId: string, due: string, kind: string) => `${itemId}\u0000${due}\u0000${kind}`;
        const sentKeys = new Set(sentLogs.map((l) => keyOf(l.item_id, l.due_date, l.kind)));
        const toSend = qualified
          .filter((q) => !sentKeys.has(keyOf(q.itemId, q.dueDate, q.kind)))
          .sort(
            (a, b) =>
              KIND_PRIORITY[a.kind] - KIND_PRIORITY[b.kind] ||
              (a.dueDate < b.dueDate ? -1 : a.dueDate > b.dueDate ? 1 : a.itemTitle.localeCompare(b.itemTitle)),
          );
        if (!toSend.length) continue;

        const message = bookingReminderEmail(toSend);
        try {
          await send({ to: email, ...message });
        } catch (err) {
          console.error(`[reminders] ${errorTag(err)}`);
          failed += 1;
          continue;
        }

        const logRows = toSend.map((item) => ({
          user_id: user.id,
          item_id: item.itemId,
          due_date: item.dueDate,
          kind: item.kind,
          sent_at: now,
        }));
        await conn
          .insertInto("booking_reminder_log")
          .values(logRows)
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

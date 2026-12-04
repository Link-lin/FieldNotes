import { createHash, timingSafeEqual } from "node:crypto";
import { getDb } from "@/server/core/db/client";
import { HttpError } from "@/server/core/http/errors";
import { handle, json } from "@/server/core/http/respond";
import { mailConfigured } from "@/server/core/mail";
import { runBookingReminderSweep } from "@/server/modules/reminders/reminders.service";

const sha256 = (v: string) => createHash("sha256").update(v).digest();

function bearerMatches(authHeader: string | null, secret: string): boolean {
  const provided = authHeader?.match(/^Bearer\s+(.+)$/)?.[1]?.trim();
  return Boolean(provided && timingSafeEqual(sha256(provided), sha256(secret)));
}

/**
 * BOOK-6: internal cron/scheduler trigger for one idempotent booking-reminder email sweep.
 * Protected by constant-time Bearer `REMINDER_CRON_SECRET`; returns `503` when unconfigured.
 */
export function POST(req: Request): Promise<Response> {
  return handle(async () => {
    const secret = process.env.REMINDER_CRON_SECRET?.trim();
    if (!secret || !mailConfigured())
      throw new HttpError(503, "reminders_unavailable", "Booking reminders are not configured on this server.");
    if (!bearerMatches(req.headers.get("authorization"), secret))
      throw new HttpError(401, "unauthorized", "Invalid authorization token.");
    return json(await runBookingReminderSweep(getDb()), 200);
  });
}

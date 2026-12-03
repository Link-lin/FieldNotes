import { createHash, timingSafeEqual } from "node:crypto";
import { getDb } from "@/server/core/db/client";
import { handle, json } from "@/server/core/http/respond";
import { mailConfigured } from "@/server/core/mail";
import { runBookingReminderSweep } from "@/server/modules/reminders/reminders.service";

function sha256(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

function bearerMatches(authHeader: string | null, secret: string): boolean {
  if (!authHeader) return false;
  const match = authHeader.match(/^Bearer\s+(.+)$/);
  if (!match?.[1]) return false;
  const provided = match[1].trim();
  if (!provided) return false;
  return timingSafeEqual(sha256(provided), sha256(secret));
}

/**
 * BOOK-6: internal cron/scheduler trigger for one idempotent booking-reminder email sweep.
 * Protected by constant-time Bearer `REMINDER_CRON_SECRET`; returns `503` when unconfigured.
 */
export function POST(req: Request): Promise<Response> {
  return handle(async () => {
    const secret = process.env.REMINDER_CRON_SECRET?.trim();
    if (!secret || !mailConfigured()) {
      return json(
        {
          error: {
            code: "reminders_unavailable",
            message: "Booking reminders are not configured on this server.",
          },
        },
        503,
      );
    }
    if (!bearerMatches(req.headers.get("authorization"), secret)) {
      return json(
        {
          error: {
            code: "unauthorized",
            message: "Invalid authorization token.",
          },
        },
        401,
      );
    }
    const result = await runBookingReminderSweep(getDb());
    return json(result, 200);
  });
}

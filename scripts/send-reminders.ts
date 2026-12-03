/**
 * `npm run reminders:send`: runs one idempotent booking-reminder email sweep (BOOK-5, BOOK-6)
 * and prints aggregate counts only (zero PII or trip content).
 */
import { createDb } from "@/server/core/db/client";
import { mailConfigured } from "@/server/core/mail";
import { runBookingReminderSweep } from "@/server/modules/reminders/reminders.service";
import { describeDbError } from "./db-error";
import { loadEnvFile } from "./env-file";

loadEnvFile();

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("Set DATABASE_URL first. See .env.example.");
  process.exit(1);
}
if (!mailConfigured()) {
  console.error("Set SMTP_URL and MAIL_FROM to send booking reminders.");
  process.exit(1);
}

const db = createDb(url);
try {
  const result = await runBookingReminderSweep(db);
  console.log(JSON.stringify(result));
} catch (err) {
  console.error("Reminders sweep failed:", describeDbError(err));
  process.exitCode = 1;
} finally {
  await db.destroy();
}

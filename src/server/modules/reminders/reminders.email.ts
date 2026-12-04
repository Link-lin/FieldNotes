import type { ReminderKind } from "@/server/core/db/schema";
import {
  escapeEmailHtml,
  MAIL_C,
  MAIL_MONO,
  MAIL_SANS,
  MAIL_SERIF,
  oneLineEmail,
  renderEmailShell,
} from "@/server/core/mail-html";

export type ReminderDigestItem = {
  tripId: string;
  tripTitle: string;
  itemTitle: string;
  dueDate: string;
  kind: ReminderKind;
  daysUntilDue: number;
  url: string;
};

const urgencyLabel = (kind: ReminderKind, daysUntilDue: number) =>
  kind === "overdue"
    ? "Overdue"
    : kind === "due_today"
      ? "Due today"
      : daysUntilDue === 1
        ? "Due in 1 day"
        : `Due in ${daysUntilDue} days`;

/** BOOK-6: privacy-safe daily booking-reminder digest email (no notes, prices, addresses, or refs). */
export function bookingReminderEmail(items: readonly ReminderDigestItem[]): {
  subject: string;
  text: string;
  html: string;
} {
  const count = items.length;
  const overdueCount = items.filter((i) => i.kind === "overdue").length;
  const subject =
    `Field Notes: ${count} booking ${count === 1 ? "reminder" : "reminders"}` +
    (overdueCount > 0 ? ` (${overdueCount} overdue)` : "");

  const byTrip = new Map<string, { tripTitle: string; url: string; entries: ReminderDigestItem[] }>();
  for (const item of items) {
    const g = byTrip.get(item.tripId) ?? {
      tripTitle: oneLineEmail(item.tripTitle),
      url: oneLineEmail(item.url),
      entries: [],
    };
    g.entries.push(item);
    byTrip.set(item.tripId, g);
  }

  const textLines: string[] = [
    `You have ${count} booking ${count === 1 ? "item" : "items"} needing attention on Field Notes.`,
    "",
  ];
  for (const group of byTrip.values()) {
    textLines.push(group.tripTitle);
    for (const entry of group.entries)
      textLines.push(
        `  - ${oneLineEmail(entry.itemTitle)} — ${urgencyLabel(entry.kind, entry.daysUntilDue)} (book by ${entry.dueDate})`,
      );
    textLines.push(`  Open bookings: ${group.url}`, "");
  }
  textLines.push(
    "You can turn off or adjust booking reminders in Field Notes Settings.",
    "",
    "Field Notes, a private trip planner",
  );

  const tripSectionsHtml = [...byTrip.values()]
    .map((group) => {
      const rows = group.entries
        .map((entry) => {
          const badge = escapeEmailHtml(urgencyLabel(entry.kind, entry.daysUntilDue));
          const title = escapeEmailHtml(oneLineEmail(entry.itemTitle));
          const badgeColor = entry.kind === "overdue" ? MAIL_C.accentInk : MAIL_C.ink2;
          return `<tr><td style="padding:10px 0;border-top:1px solid ${MAIL_C.line};font-family:${MAIL_SANS};font-size:15px;line-height:1.45;color:${MAIL_C.ink};"><strong>${title}</strong><br><span style="font-family:${MAIL_MONO};font-size:12px;color:${badgeColor};">${badge}</span><span style="font-family:${MAIL_MONO};font-size:12px;color:${MAIL_C.ink3};"> &middot; Book by ${escapeEmailHtml(entry.dueDate)}</span></td></tr>`;
        })
        .join("");
      return `<tr><td class="fn-pad" style="padding:24px 40px 0;"><p style="margin:0 0 8px;font-family:${MAIL_SERIF};font-size:20px;line-height:1.25;font-weight:700;color:${MAIL_C.ink};">${escapeEmailHtml(group.tripTitle)}</p><table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">${rows}</table><p style="margin:14px 0 0;font-family:${MAIL_SANS};font-size:14px;"><a href="${escapeEmailHtml(group.url)}" style="color:${MAIL_C.accentInk};font-weight:600;text-decoration:none;">Open bookings &rarr;</a></p></td></tr>`;
    })
    .join("");

  const html = renderEmailShell({
    subject,
    cardPaddingBottom: "32px",
    cardContentHtml: `<tr><td class="fn-pad" style="padding:34px 40px 0;"><p style="margin:0 0 12px;font-family:${MAIL_MONO};font-size:11px;line-height:1.4;font-weight:500;letter-spacing:2.5px;text-transform:uppercase;color:${MAIL_C.accentInk};">Booking reminders</p><h1 style="margin:0;font-family:${MAIL_SERIF};font-size:28px;line-height:1.15;font-weight:700;color:${MAIL_C.ink};">${count} ${count === 1 ? "booking needs" : "bookings need"} attention</h1></td></tr>${tripSectionsHtml}`,
    footerHtml: "Manage or turn off booking reminders anytime in Field Notes Settings.",
  });
  return { subject, text: textLines.join("\n"), html };
}

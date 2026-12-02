import type { ReminderKind } from "@/server/core/db/schema";

export type ReminderDigestItem = {
  tripId: string;
  tripTitle: string;
  itemTitle: string;
  dueDate: string;
  kind: ReminderKind;
  daysUntilDue: number;
  url: string;
};

/** Control characters (including CR/LF header injection) become single spaces. */
const oneLine = (text: string) => text.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();

const escapeHtml = (text: string) =>
  text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

function urgencyLabel(kind: ReminderKind, daysUntilDue: number): string {
  if (kind === "overdue") return "Overdue";
  if (kind === "due_today") return "Due today";
  return daysUntilDue === 1 ? "Due in 1 day" : `Due in ${daysUntilDue} days`;
}

const C = {
  page: "#f3ecdb",
  card: "#fffdf6",
  line: "#e4d9bf",
  ink: "#3a3026",
  ink2: "#675c4c",
  ink3: "#766a55",
  ctl: "#8e8066",
  accent: "#de4f2a",
  accentInk: "#a63615",
};
const SERIF = "'Source Serif 4','Source Serif Pro',Georgia,'Times New Roman',serif";
const SANS = "-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif";
const MONO = "'IBM Plex Mono','SFMono-Regular',Menlo,Consolas,monospace";

/**
 * BOOK-6: builds one privacy-safe daily booking-reminder digest email.
 * Names ONLY trip titles, item titles, due dates, urgency labels, and deep links to `/trips/{tripId}?view=bookings` —
 * never notes, prices, addresses, or confirmation references.
 */
export function bookingReminderEmail(items: readonly ReminderDigestItem[]): {
  subject: string;
  text: string;
  html: string;
} {
  const count = items.length;
  const overdueCount = items.filter((i) => i.kind === "overdue").length;
  const subject =
    overdueCount > 0
      ? `Field Notes: ${count} booking ${count === 1 ? "reminder" : "reminders"} (${overdueCount} overdue)`
      : `Field Notes: ${count} booking ${count === 1 ? "reminder" : "reminders"}`;

  // Group by trip preserving order of first appearance.
  const byTrip = new Map<string, { tripTitle: string; url: string; entries: ReminderDigestItem[] }>();
  for (const item of items) {
    let group = byTrip.get(item.tripId);
    if (!group) {
      group = { tripTitle: oneLine(item.tripTitle), url: oneLine(item.url), entries: [] };
      byTrip.set(item.tripId, group);
    }
    group.entries.push(item);
  }

  const textLines: string[] = [
    `You have ${count} booking ${count === 1 ? "item" : "items"} needing attention on Field Notes.`,
    "",
  ];
  for (const group of byTrip.values()) {
    textLines.push(`${group.tripTitle}`);
    for (const entry of group.entries) {
      const label = urgencyLabel(entry.kind, entry.daysUntilDue);
      textLines.push(`  - ${oneLine(entry.itemTitle)} — ${label} (book by ${entry.dueDate})`);
    }
    textLines.push(`  Open bookings: ${group.url}`);
    textLines.push("");
  }
  textLines.push("You can turn off or adjust booking reminders in Field Notes Settings.");
  textLines.push("");
  textLines.push("Field Notes, a private trip planner");

  const tripSectionsHtml = [...byTrip.values()]
    .map((group) => {
      const rows = group.entries
        .map((entry) => {
          const badge = escapeHtml(urgencyLabel(entry.kind, entry.daysUntilDue));
          const title = escapeHtml(oneLine(entry.itemTitle));
          const due = escapeHtml(entry.dueDate);
          const badgeColor = entry.kind === "overdue" ? C.accentInk : C.ink2;
          return `
            <tr>
              <td style="padding:10px 0;border-top:1px solid ${C.line};font-family:${SANS};font-size:15px;line-height:1.45;color:${C.ink};">
                <strong>${title}</strong><br>
                <span style="font-family:${MONO};font-size:12px;color:${badgeColor};">${badge}</span>
                <span style="font-family:${MONO};font-size:12px;color:${C.ink3};"> &middot; Book by ${due}</span>
              </td>
            </tr>`;
        })
        .join("");

      const tripTitleHtml = escapeHtml(group.tripTitle);
      const urlHtml = escapeHtml(group.url);
      return `
        <tr>
          <td class="fn-pad" style="padding:24px 40px 0;">
            <p style="margin:0 0 8px;font-family:${SERIF};font-size:20px;line-height:1.25;font-weight:700;color:${C.ink};">${tripTitleHtml}</p>
            <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
              ${rows}
            </table>
            <p style="margin:14px 0 0;font-family:${SANS};font-size:14px;">
              <a href="${urlHtml}" style="color:${C.accentInk};font-weight:600;text-decoration:none;">Open bookings &rarr;</a>
            </p>
          </td>
        </tr>`;
    })
    .join("");

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${escapeHtml(subject)}</title>
</head>
<body style="margin:0;padding:0;background:${C.page};-webkit-text-size-adjust:100%;">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background:${C.page};">
<tr><td align="center" style="padding:36px 12px 40px;">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:560px;">
  <tr><td style="padding:0 8px 16px;font-family:${MONO};font-size:11px;line-height:1;font-weight:500;letter-spacing:3px;text-transform:uppercase;color:${C.ink2};">
    <span style="display:inline-block;width:9px;height:9px;border-radius:50%;background:${C.accent};margin-right:10px;vertical-align:0;"></span>Field Notes
  </td></tr>
  <tr><td style="background:${C.card};border:1px solid ${C.line};border-radius:20px;padding-bottom:32px;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
      <tr><td class="fn-pad" style="padding:34px 40px 0;">
        <p style="margin:0 0 12px;font-family:${MONO};font-size:11px;line-height:1.4;font-weight:500;letter-spacing:2.5px;text-transform:uppercase;color:${C.accentInk};">Booking reminders</p>
        <h1 style="margin:0;font-family:${SERIF};font-size:28px;line-height:1.15;font-weight:700;color:${C.ink};">${count} ${count === 1 ? "booking needs" : "bookings need"} attention</h1>
      </td></tr>
      ${tripSectionsHtml}
    </table>
  </td></tr>
  <tr><td style="padding:20px 20px 0;font-family:${SANS};font-size:12px;line-height:1.6;color:${C.ink3};text-align:center;">
    Manage or turn off booking reminders anytime in Field Notes Settings.
  </td></tr>
  <tr><td style="padding:12px 20px 0;font-family:${MONO};font-size:10px;line-height:1;font-weight:500;letter-spacing:2px;text-transform:uppercase;color:${C.ctl};text-align:center;">Field Notes &middot; a private trip planner</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;

  return { subject, text: textLines.join("\n"), html };
}

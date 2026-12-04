import {
  escapeEmailHtml,
  MAIL_C,
  MAIL_MONO,
  MAIL_SANS,
  MAIL_SERIF,
  oneLineEmail,
  renderEmailShell,
} from "@/server/core/mail-html";
import type { Role } from "@/shared/dto";
import { ROLE_LABEL, ROLE_YOU_CAN } from "@/shared/roles";

export type InvitationEmailInput = {
  tripTitle: string;
  inviterName: string;
  inviteeEmail: string;
  role: Role;
  url: string;
  expiresAt: Date;
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const day = (d: Date) => `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
const field = (label: string, value: string, side: "left" | "right") =>
  `<td class="fn-col" width="50%" valign="top" style="padding:18px ${side === "left" ? "14px" : "0"} 0 0;"><p style="margin:0 0 6px;font-family:${MAIL_MONO};font-size:10px;line-height:1.4;font-weight:500;letter-spacing:2px;text-transform:uppercase;color:${MAIL_C.ctl};">${label}</p><p style="margin:0;font-family:${MAIL_SERIF};font-size:17px;line-height:1.35;color:${MAIL_C.ink};word-break:break-word;">${value}</p></td>`;

/** ACCESS-3: single-use trip invitation email without private itinerary content. */
export function invitationEmail(input: InvitationEmailInput): { subject: string; text: string; html: string } {
  const [title, who, expires] = [
    oneLineEmail(input.tripTitle),
    oneLineEmail(input.inviterName),
    `${day(input.expiresAt)} (UTC)`,
  ];
  const [can, role] = [ROLE_YOU_CAN[input.role], ROLE_LABEL[input.role]];
  const subject = `${who} shared \u201c${title}\u201d with you on Field Notes`;
  const text = [
    `${who} shared a trip with you on Field Notes.`,
    "",
    `    ${title}`,
    "",
    can,
    "",
    `    Invited by     ${who}`,
    `    Your role      ${role}`,
    `    Sign in as     ${input.inviteeEmail} (with Google)`,
    `    Link expires   ${expires}`,
    "",
    "Open the trip:",
    input.url,
    "",
    "The link works for one Google account. If you weren't expecting this, you can ignore this email.",
    "",
    "Field Notes, a private trip planner",
  ].join("\n");

  const [t, w, e, u] = [
    escapeEmailHtml(title),
    escapeEmailHtml(who),
    escapeEmailHtml(input.inviteeEmail),
    escapeEmailHtml(input.url),
  ];
  const html = renderEmailShell({
    subject,
    preview: `${w} shared it with you. Open it and sign in with Google as ${e}.`,
    extraCss: `@media (max-width: 480px) {.fn-pad{padding-left:24px!important;padding-right:24px!important;}.fn-title{font-size:28px!important;}.fn-col{display:block!important;width:100%!important;padding-right:0!important;}}`,
    cardContentHtml: `
      <tr><td class="fn-pad" style="padding:38px 44px 0;">
        <p style="margin:0 0 16px;font-family:${MAIL_MONO};font-size:11px;line-height:1.4;font-weight:500;letter-spacing:2.5px;text-transform:uppercase;color:${MAIL_C.accentInk};">A trip, shared with you</p>
        <h1 class="fn-title" style="margin:0 0 16px;font-family:${MAIL_SERIF};font-size:34px;line-height:1.12;font-weight:700;letter-spacing:-0.3px;color:${MAIL_C.ink};">${t}</h1>
        <p style="margin:0;font-family:${MAIL_SANS};font-size:16px;line-height:1.6;color:${MAIL_C.ink2};"><strong style="color:${MAIL_C.ink};font-weight:600;">${w}</strong> shared this trip with you on Field Notes. ${escapeEmailHtml(can)}</p>
      </td></tr>
      <tr><td class="fn-pad" style="padding:30px 44px 0;"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="border-top:1px dashed ${MAIL_C.perforation};"><tr>${field("Invited by", w, "left")}${field("Your role", escapeEmailHtml(role), "right")}</tr><tr>${field("Sign in with Google as", e, "left")}${field("Link expires", expires, "right")}</tr></table></td></tr>
      <tr><td class="fn-pad" style="padding:32px 44px 0;"><table role="presentation" cellspacing="0" cellpadding="0" border="0"><tr><td bgcolor="${MAIL_C.ink}" style="border-radius:999px;"><a href="${u}" style="display:inline-block;padding:15px 30px;border-radius:999px;font-family:${MAIL_SANS};font-size:16px;line-height:1;font-weight:600;color:${MAIL_C.card};text-decoration:none;">Open the trip&nbsp;&rarr;</a></td></tr></table></td></tr>
      <tr><td class="fn-pad" style="padding:20px 44px 38px;font-family:${MAIL_SANS};font-size:13px;line-height:1.6;color:${MAIL_C.ink3};">Or open this link in your browser:<br><a href="${u}" style="font-family:${MAIL_MONO};font-size:12px;color:${MAIL_C.accentInk};text-decoration:none;word-break:break-all;">${u}</a></td></tr>`,
    footerHtml:
      "The link works for one Google account.<br>If you weren&rsquo;t expecting this, you can ignore this email.",
  });
  return { subject, text, html };
}

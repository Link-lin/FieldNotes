export const MAIL_C = {
  page: "#f3ecdb",
  card: "#fffdf6",
  line: "#e4d9bf",
  perforation: "#cbbd9c",
  ink: "#3a3026",
  ink2: "#675c4c",
  ink3: "#766a55",
  ctl: "#8e8066",
  accent: "#de4f2a",
  accentInk: "#a63615",
} as const;
export const MAIL_SERIF = "'Source Serif 4','Source Serif Pro',Georgia,'Times New Roman',serif";
export const MAIL_SANS = "-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif";
export const MAIL_MONO = "'IBM Plex Mono','SFMono-Regular',Menlo,Consolas,monospace";

export const oneLineEmail = (text: string) => text.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
export const escapeEmailHtml = (text: string) =>
  text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

export function renderEmailShell(opts: {
  subject: string;
  preview?: string;
  extraCss?: string;
  cardPaddingBottom?: string;
  cardContentHtml: string;
  footerHtml: string;
}): string {
  const preheader = opts.preview
    ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">${opts.preview}${"&#847;&zwnj;&nbsp;".repeat(30)}</div>`
    : "";
  const css = opts.extraCss ? `<style>${opts.extraCss}</style>` : "";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light"><meta name="format-detection" content="telephone=no, date=no, address=no, email=no"><title>${escapeEmailHtml(opts.subject)}</title>${css}</head><body style="margin:0;padding:0;background:${MAIL_C.page};-webkit-text-size-adjust:100%;">${preheader}<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background:${MAIL_C.page};"><tr><td align="center" style="padding:36px 12px 40px;"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:560px;"><tr><td style="padding:0 8px 16px;font-family:${MAIL_MONO};font-size:11px;line-height:1;font-weight:500;letter-spacing:3px;text-transform:uppercase;color:${MAIL_C.ink2};"><span style="display:inline-block;width:9px;height:9px;border-radius:50%;background:${MAIL_C.accent};margin-right:10px;vertical-align:0;"></span>Field Notes</td></tr><tr><td style="background:${MAIL_C.card};border:1px solid ${MAIL_C.line};border-radius:20px;${opts.cardPaddingBottom ? `padding-bottom:${opts.cardPaddingBottom};` : ""}"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">${opts.cardContentHtml}</table></td></tr><tr><td style="padding:20px 20px 0;font-family:${MAIL_SANS};font-size:12px;line-height:1.65;color:${MAIL_C.ink3};text-align:center;">${opts.footerHtml}</td></tr><tr><td style="padding:14px 20px 0;font-family:${MAIL_MONO};font-size:10px;line-height:1;font-weight:500;letter-spacing:2px;text-transform:uppercase;color:${MAIL_C.ctl};text-align:center;">Field Notes &middot; a private trip planner</td></tr></table></td></tr></table></body></html>`;
}

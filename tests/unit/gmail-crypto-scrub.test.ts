import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decryptToken, encryptToken } from "@/server/modules/gmail/crypto";
import {
  extractPlainText,
  MAX_EMAIL_BODY_CHARS,
  passesLuhn,
  scrubPdfFilename,
  scrubSensitiveText,
  type GmailMessagePart,
} from "@/server/modules/gmail/scrub";

const b64url = (text: string) => Buffer.from(text, "utf8").toString("base64url");

describe("gmail token crypto (AES-256-GCM + HKDF-SHA256)", () => {
  beforeEach(() => {
    vi.stubEnv("AUTH_SECRET", "test-auth-secret-material-32bytes-minimum");
    vi.stubEnv("TOKEN_ENCRYPTION_KEY", "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("round-trips tokens with unique IVs in v1:<iv>:<tag>:<ct> format", () => {
    const token = "ya29.a0AfH6SMB_example_access_token_1234567890";
    const enc1 = encryptToken(token);
    const enc2 = encryptToken(token);

    expect(enc1).not.toBe(enc2);
    expect(enc1).not.toContain(token);
    const parts = enc1.split(":");
    expect(parts).toHaveLength(4);
    expect(parts[0]).toBe("v1");

    expect(decryptToken(enc1)).toBe(token);
    expect(decryptToken(enc2)).toBe(token);
  });

  it("prefers TOKEN_ENCRYPTION_KEY over AUTH_SECRET and rejects cross-key decryption", () => {
    const encWithAuth = encryptToken("refresh-secret-token");
    vi.stubEnv("TOKEN_ENCRYPTION_KEY", "dedicated-token-encryption-key-material");
    const encWithDedicated = encryptToken("refresh-secret-token");

    expect(decryptToken(encWithDedicated)).toBe("refresh-secret-token");
    expect(() => decryptToken(encWithAuth)).toThrow(/authentication failed/i);
  });

  it("rejects tampered ciphertext, tampered auth tag, tampered IV, and invalid format", () => {
    const enc = encryptToken("sensitive-oauth-refresh-token");
    const [ver, iv, tag, ct] = enc.split(":") as [string, string, string, string];

    const flipFirstByte = (b64: string) => {
      const buf = Buffer.from(b64, "base64");
      buf[0] = (buf[0] ?? 0) ^ 0xff;
      return buf.toString("base64");
    };

    expect(() => decryptToken(`${ver}:${iv}:${tag}:${flipFirstByte(ct)}`)).toThrow(/authentication failed/i);
    expect(() => decryptToken(`${ver}:${iv}:${flipFirstByte(tag)}:${ct}`)).toThrow(/authentication failed/i);
    expect(() => decryptToken(`${ver}:${flipFirstByte(iv)}:${tag}:${ct}`)).toThrow(/authentication failed/i);
    expect(() => decryptToken("v2:abc:def:ghi")).toThrow(/invalid encrypted token format/i);
    expect(() => decryptToken("not-a-valid-token")).toThrow(/invalid encrypted token format/i);
  });

  it("throws a clear error when neither TOKEN_ENCRYPTION_KEY nor AUTH_SECRET is set", () => {
    vi.stubEnv("AUTH_SECRET", "");
    vi.stubEnv("TOKEN_ENCRYPTION_KEY", "");
    expect(() => encryptToken("tok")).toThrow(/TOKEN_ENCRYPTION_KEY or AUTH_SECRET/);
    expect(() => decryptToken("v1:AAAAAAAAAAAAAAAA:AAAAAAAAAAAAAAAAAAAAAA==:AA==")).toThrow(
      /TOKEN_ENCRYPTION_KEY or AUTH_SECRET/,
    );
  });
});

describe("gmail MIME extraction and HTML stripping", () => {
  it("prefers text/plain over text/html in multipart/alternative and ignores attachments", () => {
    const payload: GmailMessagePart = {
      mimeType: "multipart/mixed",
      parts: [
        {
          mimeType: "multipart/alternative",
          parts: [
            {
              mimeType: "text/plain",
              body: { data: b64url("Flight NH7 confirmed\r\nRecord locator: H8K2QP\r\n\r\n\r\nTotal: USD 1240.00") },
            },
            {
              mimeType: "text/html",
              body: { data: b64url("<html><body><p>HTML version should not be used</p></body></html>") },
            },
          ],
        },
        {
          mimeType: "text/plain",
          filename: "itinerary.txt",
          body: { data: b64url("ATTACHMENT SECRET SHOULD BE IGNORED") },
        },
        {
          mimeType: "application/pdf",
          filename: "receipt.pdf",
          body: { attachmentId: "att-1" },
        },
      ],
    };

    const text = extractPlainText(payload);
    expect(text).toContain("Flight NH7 confirmed");
    expect(text).toContain("Record locator: H8K2QP");
    expect(text).not.toContain("HTML version");
    expect(text).not.toContain("ATTACHMENT SECRET");
    expect(text).not.toContain("\n\n\n");
  });

  it("strips HTML head, scripts, styles, comments, and tags while decoding entities cleanly", () => {
    const html = `
      <!doctype html>
      <html>
        <head>
          <title>Booking Receipt</title>
          <style>.hidden { display: none; }</style>
        </head>
        <body>
          <!-- tracking pixel -->
          <script>alert("xss")</script>
          <h1>Hotel Okura Kyoto</h1>
          <table>
            <tr><td>Check-in:</td><td>Nov 16, 2026 &mdash; 15:00</td></tr>
            <tr><td>Confirmation:</td><td>#48291042</td></tr>
            <tr><td>Total:</td><td>&yen;68,000 &amp; taxes (&amp;lt;included&amp;gt;)</td></tr>
          </table>
          <p>We&#39;re looking forward to your stay.<br/>Safe travels&#x21;</p>
        </body>
      </html>
    `;
    const payload: GmailMessagePart = {
      mimeType: "text/html",
      body: { data: b64url(html) },
    };

    const text = extractPlainText(payload);
    expect(text).toContain("Hotel Okura Kyoto");
    expect(text).toContain("Check-in: Nov 16, 2026 — 15:00");
    expect(text).toContain("Confirmation: #48291042");
    expect(text).toContain("¥68,000 & taxes (&lt;included&gt;)");
    expect(text).toContain("We're looking forward to your stay.\nSafe travels!");
    expect(text).not.toContain("alert(");
    expect(text).not.toContain(".hidden");
    expect(text).not.toContain("tracking pixel");
    expect(text).not.toContain("<table");
  });

  it("strips unclosed <script> and <style> tails cleanly in truncated HTML", () => {
    const html = `
      <div>Flight NH7 confirmed</div>
      <style>.footer { color: red;
    `;
    const htmlScript = `
      <p>Hotel Okura Kyoto #48291042</p>
      <script>const stolen = "should-never-appear";
    `;
    expect(extractPlainText({ mimeType: "text/html", body: { data: b64url(html) } })).toBe("Flight NH7 confirmed");
    expect(extractPlainText({ mimeType: "text/html", body: { data: b64url(htmlScript) } })).toBe(
      "Hotel Okura Kyoto #48291042",
    );
  });

  it("ignores parts marked Content-Disposition: attachment even without a filename", () => {
    const payload: GmailMessagePart = {
      mimeType: "multipart/mixed",
      parts: [
        { mimeType: "text/plain", body: { data: b64url("Visible booking details") } },
        {
          mimeType: "text/plain",
          headers: [{ name: "Content-Disposition", value: "attachment; size=120" }],
          body: { data: b64url("Hidden attachment text") },
        },
      ],
    };

    expect(extractPlainText(payload)).toBe("Visible booking details");
  });
});

describe("gmail PII scrubbing and length clamping (GMAIL-5)", () => {
  it("validates Luhn checksum accurately", () => {
    expect(passesLuhn("4532015112830366")).toBe(true);
    expect(passesLuhn("378282246310005")).toBe(true);
    expect(passesLuhn("4532015112830367")).toBe(false);
  });

  it("redacts Luhn-valid payment cards, SSNs, and explicit passport numbers while preserving booking confirmation codes", () => {
    const sample = [
      "ANA Flight NH7 SFO -> NRT on 2026-11-15",
      "Confirmation code: H8K2QP",
      "Hotel reservation #48291042",
      "Non-Luhn e-ticket reference: 0162345678902",
      "Paid with Visa 4532-0151-1283-0366 and Amex 3782 822463 10005 (backup 4532015112830366, dotted 4111.1111.1111.1111)",
      "Traveler SSN: 123-45-6789",
      "Passport No: A12345678",
      "Passport #E98765432",
      "Reminder: Passport required at international check-in.",
    ].join("\n");

    const scrubbed = scrubSensitiveText(sample);

    // Booking confirmation codes and ordinary text remain intact
    expect(scrubbed).toContain("Confirmation code: H8K2QP");
    expect(scrubbed).toContain("Hotel reservation #48291042");
    expect(scrubbed).toContain("0162345678902");
    expect(scrubbed).toContain("2026-11-15");
    expect(scrubbed).toContain("Passport required at international check-in.");

    // Sensitive numbers are redacted
    expect(scrubbed).not.toContain("4532-0151-1283-0366");
    expect(scrubbed).not.toContain("3782 822463 10005");
    expect(scrubbed).not.toContain("4532015112830366");
    expect(scrubbed).not.toContain("4111.1111.1111.1111");
    expect(scrubbed).toContain("[redacted card]");
    expect(scrubbed).not.toContain("123-45-6789");
    expect(scrubbed).toContain("[redacted id]");
    expect(scrubbed).not.toContain("A12345678");
    expect(scrubbed).not.toContain("E98765432");
    expect(scrubbed).toContain("passport: [redacted]");
  });

  it("clamps long messages cleanly to at most 8,000 characters", () => {
    const huge = "Flight details line.\n".repeat(1_000);
    expect(huge.length).toBeGreaterThan(MAX_EMAIL_BODY_CHARS);
    const scrubbed = scrubSensitiveText(huge);
    expect(scrubbed.length).toBeLessThanOrEqual(MAX_EMAIL_BODY_CHARS);
    expect(scrubbed.endsWith("…[truncated]")).toBe(true);
  });

  it("redacts Luhn-valid payment cards wrapped across a single newline in PDF text", () => {
    const wrapped = [
      "Card ending: 4111 1111\n1111 1111",
      "Backup Visa: 4532-0151\r\n  1283-0366",
      "Hyphen wrapped: 4111-1111-\n1111-1111",
      "Amex: 3782 822463\n10005",
      "Booking refs: 2026\n1115",
    ].join("\n\n");
    const scrubbed = scrubSensitiveText(wrapped);
    expect(scrubbed).not.toContain("4111 1111");
    expect(scrubbed).not.toContain("4532-0151");
    expect(scrubbed).not.toContain("4111-1111-");
    expect(scrubbed).not.toContain("3782 822463");
    expect(scrubbed).toContain("Booking refs: 2026\n1115");
    expect(scrubbed.match(/\[redacted card\]/g)).toHaveLength(4);
  });

  it("redacts underscore-delimited SSNs and payment card numbers in text and PDF filenames", () => {
    const fnSsn = scrubPdfFilename("Booking_123-45-6789.pdf");
    expect(fnSsn).not.toContain("123-45-6789");
    expect(fnSsn).toContain("[redacted id]");

    const fnCard = scrubPdfFilename("Receipt_4111_1111_1111_1111.pdf");
    expect(fnCard).not.toContain("4111_1111_1111_1111");
    expect(fnCard).toContain("[redacted card]");

    const text = scrubSensitiveText("File Booking_123-45-6789 paid with 4111_1111_1111_1111");
    expect(text).not.toContain("123-45-6789");
    expect(text).not.toContain("4111_1111_1111_1111");
    expect(text).toContain("[redacted id]");
    expect(text).toContain("[redacted card]");
  });
});

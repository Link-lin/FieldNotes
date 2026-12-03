import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { encryptToken } from "@/server/modules/gmail/crypto";
import { MAX_PDF_EXTRACT_BYTES } from "@/server/modules/gmail/pdf-text";
import {
  extractPdfAttachmentTargets,
  extractPdfAttachments,
  type GmailMessagePart,
} from "@/server/modules/gmail/scrub";

const mockedRepo = vi.hoisted(() => ({
  connection: null as {
    user_id: string;
    gmail_email: string;
    access_token_enc: string;
    refresh_token_enc: string;
    access_expires_at: Date;
    status: "active" | "expired";
    connected_at: Date;
    last_used_at: Date | null;
  } | null,
  lastUsedCalls: 0,
}));

vi.mock("@/server/modules/gmail/gmail.repository", () => ({
  findGmailConnection: async (_db: unknown, userId: string) =>
    mockedRepo.connection && mockedRepo.connection.user_id === userId ? mockedRepo.connection : undefined,
  touchGmailLastUsed: async () => {
    mockedRepo.lastUsedCalls += 1;
  },
  markGmailConnectionExpired: async () => {},
  updateGmailAccessToken: async () => {},
  upsertGmailConnection: async () => {},
  deleteGmailConnection: async () => {},
}));

const { readGmailMessage } = await import("@/server/modules/gmail/gmail.service");

function makeSimplePdf(lines: string[]): Buffer {
  const ops = lines.map((l, i) => `${i === 0 ? "72 720 Td" : "0 -16 Td"} (${l}) Tj`).join("\n");
  const content = Buffer.from(`BT /F1 12 Tf ${ops} ET`, "latin1");
  const objects = [
    `1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n`,
    `2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n`,
    `3 0 obj\n<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>\nendobj\n`,
    `4 0 obj\n<< /Length ${content.length} >>\nstream\n${content.toString("latin1")}\nendstream\nendobj\n`,
  ];
  return Buffer.from(`%PDF-1.4\n${objects.join("")}trailer\n<< /Root 1 0 R >>\n%%EOF\n`, "latin1");
}

let server: Server;
let mockOrigin = "";

const ticketPdf = makeSimplePdf([
  "ANA Flight NH7 SFO -> HND on 2026-11-15",
  "Confirmation: H8K2QP",
  "Total: USD 1240.00",
  "Paid with card 4532-0151-1283-0366",
  "Traveler SSN: 123-45-6789",
  "Passport No: A12345678",
]);
const receiptPdf = makeSimplePdf(["Hotel Okura Kyoto", "Confirmation: #48291042", "Total: JPY 68000"]);

beforeAll(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", mockOrigin || "http://127.0.0.1");
    if (url.pathname === "/gmail/v1/users/me/messages/msg_pdf_1") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          id: "msg_pdf_1",
          snippet: "Your itinerary PDF is attached.",
          payload: {
            mimeType: "multipart/mixed",
            headers: [
              { name: "Subject", value: "ANA E-Ticket & Hotel Receipt" },
              { name: "From", value: "ANA Reservations <confirm@ana.co.jp>" },
              { name: "Date", value: "Tue, 10 Nov 2026 09:15:00 -0800" },
            ],
            parts: [
              {
                mimeType: "text/plain",
                body: { data: Buffer.from("Your booking confirmation is attached.", "utf8").toString("base64url") },
              },
              {
                mimeType: "application/pdf",
                filename: "ANA_eTicket_NH7.pdf",
                body: { attachmentId: "att_ticket", size: ticketPdf.byteLength },
              },
              {
                mimeType: "application/pdf",
                filename: "Hotel_Receipt_inline.pdf",
                body: { data: receiptPdf.toString("base64url"), size: receiptPdf.byteLength },
              },
              {
                mimeType: "application/pdf",
                filename: "Broken_Fetch.pdf",
                body: { attachmentId: "att_broken", size: 512 },
              },
              {
                mimeType: "application/pdf",
                filename: "Oversized_Brochure.pdf",
                body: { attachmentId: "att_huge", size: MAX_PDF_EXTRACT_BYTES + 100 },
              },
            ],
          },
        }),
      );
      return;
    }

    if (url.pathname === "/gmail/v1/users/me/messages/msg_pdf_1/attachments/att_ticket") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: ticketPdf.toString("base64url") }));
      return;
    }

    if (url.pathname === "/gmail/v1/users/me/messages/msg_pdf_1/attachments/att_broken") {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "boom" }));
      return;
    }

    res.writeHead(404).end();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as AddressInfo;
  mockOrigin = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
});

beforeEach(() => {
  vi.stubEnv("AUTH_SECRET", "unit-test-gmail-pdf-secret-32-bytes");
  vi.stubEnv("GMAIL_API_BASE_URL", `${mockOrigin}/gmail/v1`);
  mockedRepo.lastUsedCalls = 0;
  mockedRepo.connection = {
    user_id: "user-1",
    gmail_email: "traveler@gmail.com",
    access_token_enc: encryptToken("ya29.unit-access-token"),
    refresh_token_enc: encryptToken("1//unit-refresh-token"),
    access_expires_at: new Date(Date.now() + 3600_000),
    status: "active",
    connected_at: new Date(),
    last_used_at: null,
  };
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("Gmail PDF attachment extraction & PII scrubbing (GMAIL-7)", () => {
  it("extractPdfAttachmentTargets caps at 10 attachments and 3 eligible targets <= 2 MB", () => {
    const payload: GmailMessagePart = {
      mimeType: "multipart/mixed",
      parts: [
        { mimeType: "application/pdf", filename: "huge.pdf", body: { attachmentId: "att-big", size: 3 * 1024 * 1024 } },
        { mimeType: "application/pdf", filename: "bad-id.pdf", body: { attachmentId: "../evil", size: 100 } },
        { mimeType: "application/pdf", filename: "one.pdf", body: { attachmentId: "att_1", size: 500 } },
        { mimeType: "application/pdf", filename: "two.pdf", body: { data: "JVBERi0", size: 500 } },
        { mimeType: "application/pdf", filename: "three.pdf", body: { attachmentId: "att_3" } },
        { mimeType: "application/pdf", filename: "four.pdf", body: { attachmentId: "att_4", size: 500 } },
      ],
    };

    const { attachments, targets } = extractPdfAttachmentTargets(payload, MAX_PDF_EXTRACT_BYTES);
    expect(attachments).toHaveLength(6);
    expect(targets.map((t) => t.filename)).toEqual(["one.pdf", "two.pdf", "three.pdf"]);
    expect(extractPdfAttachments(payload)).toEqual(attachments);
  });

  it("extracts and scrubs PDF attachment text inside readGmailMessage while tolerating attachment fetch errors", async () => {
    const detail = await readGmailMessage({} as never, "user-1", "msg_pdf_1");

    expect(detail.messageId).toBe("msg_pdf_1");
    expect(detail.body).toBe("Your booking confirmation is attached.");
    expect(detail.pdfAttachments).toHaveLength(4);
    expect(mockedRepo.lastUsedCalls).toBe(1);

    const ticketAtt = detail.pdfAttachments[0]!;
    expect(ticketAtt.filename).toBe("ANA_eTicket_NH7.pdf");
    expect(ticketAtt.extractedText).toContain("ANA Flight NH7 SFO -> HND on 2026-11-15");
    expect(ticketAtt.extractedText).toContain("Confirmation: H8K2QP");
    expect(ticketAtt.extractedText).toContain("Total: USD 1240.00");
    expect(ticketAtt.extractedText).toContain("[redacted card]");
    expect(ticketAtt.extractedText).toContain("[redacted id]");
    expect(ticketAtt.extractedText).toContain("passport: [redacted]");
    expect(ticketAtt.extractedText).not.toContain("4532-0151-1283-0366");
    expect(ticketAtt.extractedText).not.toContain("123-45-6789");
    expect(ticketAtt.extractedText).not.toContain("A12345678");

    const receiptAtt = detail.pdfAttachments[1]!;
    expect(receiptAtt.filename).toBe("Hotel_Receipt_inline.pdf");
    expect(receiptAtt.extractedText).toContain("Hotel Okura Kyoto");
    expect(receiptAtt.extractedText).toContain("Confirmation: #48291042");

    // Failed attachment fetch and >2 MB attachment preserve metadata without failing readGmailMessage
    expect(detail.pdfAttachments[2]).toEqual({ filename: "Broken_Fetch.pdf", size: 512 });
    expect(detail.pdfAttachments[3]).toEqual({
      filename: "Oversized_Brochure.pdf",
      size: MAX_PDF_EXTRACT_BYTES + 100,
    });
  });
});

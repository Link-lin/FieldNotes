import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { extractPdfText, MAX_PDF_EXTRACT_BYTES } from "@/server/modules/gmail/pdf-text";

type PdfObjectInput = {
  num: number;
  body: string;
  stream?: Buffer;
};

function buildPdf(objects: PdfObjectInput[], rootNum: number, extraTrailer = ""): Buffer {
  const parts: Buffer[] = [Buffer.from("%PDF-1.5\n%\xE2\xE3\xCF\xD3\n", "latin1")];
  const offsets = new Map<number, number>();
  let pos = parts[0]!.length;

  for (const obj of objects) {
    offsets.set(obj.num, pos);
    const header = Buffer.from(`${obj.num} 0 obj\n${obj.body}`, "latin1");
    parts.push(header);
    pos += header.length;
    if (obj.stream !== undefined) {
      const sHead = Buffer.from("\nstream\n", "latin1");
      const sTail = Buffer.from("\nendstream", "latin1");
      parts.push(sHead, obj.stream, sTail);
      pos += sHead.length + obj.stream.length + sTail.length;
    }
    const end = Buffer.from("\nendobj\n", "latin1");
    parts.push(end);
    pos += end.length;
  }

  const xrefPos = pos;
  const maxNum = Math.max(...objects.map((o) => o.num));
  const xrefLines = [`xref\n0 ${maxNum + 1}\n0000000000 65535 f \n`];
  for (let i = 1; i <= maxNum; i++) {
    const off = offsets.get(i);
    if (off !== undefined) {
      xrefLines.push(`${String(off).padStart(10, "0")} 00000 n \n`);
    } else {
      xrefLines.push("0000000000 65535 f \n");
    }
  }
  xrefLines.push(
    `trailer\n<< /Size ${maxNum + 1} /Root ${rootNum} 0 R ${extraTrailer}>>\nstartxref\n${xrefPos}\n%%EOF\n`,
  );
  parts.push(Buffer.from(xrefLines.join(""), "latin1"));
  return Buffer.concat(parts);
}

describe("in-memory PDF text extractor (GMAIL-7)", () => {
  it("extracts text from an uncompressed PDF with BT/ET, escapes, TJ kerning, and Form XObjects", () => {
    const content = Buffer.from(
      [
        "BT",
        "/F1 12 Tf",
        "72 720 Td",
        "(ANA Flight NH7 \\(SFO -> HND\\)) Tj",
        "0 -18 Td",
        "[(Confirmation:) -220 (H8K) -30 (2QP)] TJ",
        "T*",
        "(Price: \\200 1240.00 \\227 Confirmed) Tj",
        "ET",
        "/Fm1 Do",
      ].join("\n"),
      "latin1",
    );
    const formContent = Buffer.from("BT /F1 10 Tf 72 600 Td (Terminal 3 Gate G92) Tj ET", "latin1");

    const pdf = buildPdf(
      [
        { num: 1, body: "<< /Type /Catalog /Pages 2 0 R >>" },
        { num: 2, body: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>" },
        {
          num: 3,
          body: "<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 4 0 R >> /XObject << /Fm1 6 0 R >> >> /Contents 5 0 R >>",
        },
        { num: 4, body: "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>" },
        { num: 5, body: `<< /Length ${content.length} >>`, stream: content },
        {
          num: 6,
          body: `<< /Type /XObject /Subtype /Form /Length ${formContent.length} >>`,
          stream: formContent,
        },
      ],
      1,
    );

    const text = extractPdfText(pdf);
    expect(text).toContain("ANA Flight NH7 (SFO -> HND)");
    expect(text).toContain("Confirmation: H8K2QP");
    expect(text).toContain("Price: € 1240.00 — Confirmed");
    expect(text).toContain("Terminal 3 Gate G92");
  });

  it("decompresses FlateDecode streams including PNG Predictor row unfiltering", () => {
    const rawStream = Buffer.from(
      "BT /F1 12 Tf 72 720 Td (Hotel Okura Kyoto) Tj 0 -16 Td (Check-in: 2026-11-16) Tj ET",
      "latin1",
    );
    const compressed = deflateSync(rawStream);

    const pdf = buildPdf(
      [
        { num: 1, body: "<< /Type /Catalog /Pages 2 0 R >>" },
        { num: 2, body: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>" },
        { num: 3, body: "<< /Type /Page /Parent 2 0 R /Contents [4 0 R 5 0 R] >>" },
        { num: 4, body: `<< /Length ${compressed.length} /Filter /FlateDecode >>`, stream: compressed },
        {
          num: 5,
          body: `<< /Length 0 >>`,
          stream: Buffer.from("BT 72 680 Td (Total JPY 68000) Tj ET", "latin1"),
        },
      ],
      1,
    );

    const text = extractPdfText(pdf);
    expect(text).toContain("Hotel Okura Kyoto");
    expect(text).toContain("Check-in: 2026-11-16");
    expect(text).toContain("Total JPY 68000");

    // PNG Sub predictor (filter type 1) on a compressed stream
    const payload = Buffer.from("BT 72 720 Td (Predictor OK!) Tj ET", "latin1"); // length 31
    const cols = 31;
    const filtered = Buffer.alloc(1 + cols);
    filtered[0] = 1; // PNG Sub
    for (let i = 0; i < cols; i++) {
      const prev = i > 0 ? payload[i - 1]! : 0;
      filtered[1 + i] = (payload[i]! - prev) & 0xff;
    }
    const predCompressed = deflateSync(filtered);
    const predPdf = buildPdf(
      [
        { num: 1, body: "<< /Type /Catalog /Pages 2 0 R >>" },
        { num: 2, body: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>" },
        { num: 3, body: "<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>" },
        {
          num: 4,
          body: `<< /Length ${predCompressed.length} /Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns ${cols} >> >>`,
          stream: predCompressed,
        },
      ],
      1,
    );
    expect(extractPdfText(predPdf)).toBe("Predictor OK!");
  });

  it("supports PDF 1.5 /Type /ObjStm and /ToUnicode bfchar/bfrange CMaps with 2-byte hex codes", () => {
    const cmap = deflateSync(
      Buffer.from(
        [
          "/CIDInit /ProcSet findresource begin",
          "12 dict begin begincmap",
          "1 begincodespacerange <0000> <FFFF> endcodespacerange",
          "2 beginbfchar",
          "<0001> <004A>", // 'J'
          "<0002> <D83DDE80>", // surrogate pair '🚀'
          "endbfchar",
          "2 beginbfrange",
          "<0010> <0012> <0041>", // 0010->'A', 0011->'B', 0012->'C'
          "<0020> <0021> [<0031> <0032>]", // 0020->'1', 0021->'2'
          "endbfrange",
          "endcmap",
        ].join("\n"),
        "latin1",
      ),
    );

    const content = deflateSync(
      Buffer.from("BT /F1 12 Tf 72 720 Td <0001001000110012> Tj 20 0 Td <002000210002> Tj ET", "latin1"),
    );

    // Put object 1 (Catalog) and object 4 (Font) inside /Type /ObjStm (object 7)
    const obj1Body = "<< /Type /Catalog /Pages 2 0 R >>";
    const obj4Body = "<< /Type /Font /Subtype /Type0 /ToUnicode 5 0 R >>";
    const objStmHeader = `1 0 4 ${obj1Body.length + 1} `;
    const objStmRaw = Buffer.from(`${objStmHeader}${obj1Body} ${obj4Body}`, "latin1");
    const objStmCompressed = deflateSync(objStmRaw);

    const pdf = buildPdf(
      [
        { num: 2, body: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>" },
        {
          num: 3,
          body: "<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 4 0 R >> >> /Contents 6 0 R >>",
        },
        { num: 5, body: `<< /Length ${cmap.length} /Filter /FlateDecode >>`, stream: cmap },
        { num: 6, body: `<< /Length ${content.length} /Filter /FlateDecode >>`, stream: content },
        {
          num: 7,
          body: `<< /Type /ObjStm /N 2 /First ${objStmHeader.length} /Length ${objStmCompressed.length} /Filter /FlateDecode >>`,
          stream: objStmCompressed,
        },
      ],
      1,
    );

    const text = extractPdfText(pdf);
    expect(text).toBe("JABC 12🚀");
  });

  it("rejects non-PDF, encrypted, corrupt, oversized (> 2 MB), and zip-bomb PDFs safely", () => {
    // Non-PDF
    expect(extractPdfText(Buffer.from("<html>Not a PDF</html>"))).toBe("");
    expect(extractPdfText(Buffer.alloc(0))).toBe("");

    // Encrypted PDF
    const encryptedPdf = buildPdf(
      [
        { num: 1, body: "<< /Type /Catalog /Pages 2 0 R >>" },
        { num: 2, body: "<< /Type /Pages /Kids [] /Count 0 >>" },
        { num: 3, body: "<< /Filter /Standard /V 2 /R 3 /O (abc) /U (def) >>" },
      ],
      1,
      "/Encrypt 3 0 R ",
    );
    expect(extractPdfText(encryptedPdf)).toBe("");

    // Corrupt PDF
    expect(
      extractPdfText(Buffer.from("%PDF-1.4\n1 0 obj << /Length 999999 >>\nstream\n\xFF\xFEcorrupt", "latin1")),
    ).toBe("");

    // Oversized (> 2 MB)
    const oversized = Buffer.alloc(MAX_PDF_EXTRACT_BYTES + 1, 0x20);
    Buffer.from("%PDF-1.4\n").copy(oversized, 0);
    expect(extractPdfText(oversized)).toBe("");

    // Zip bomb: 5 MB of repeated bytes compressed into a tiny stream (> 4 MB per-stream cap)
    const bombPayload = Buffer.alloc(5 * 1024 * 1024, 0x41);
    const bombCompressed = deflateSync(bombPayload);
    expect(bombCompressed.byteLength).toBeLessThan(100_000);
    const bombPdf = buildPdf(
      [
        { num: 1, body: "<< /Type /Catalog /Pages 2 0 R >>" },
        { num: 2, body: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>" },
        { num: 3, body: "<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>" },
        { num: 4, body: `<< /Length ${bombCompressed.length} /Filter /FlateDecode >>`, stream: bombCompressed },
      ],
      1,
    );
    expect(extractPdfText(bombPdf)).toBe("");
  });

  it("caps giant bfrange CMap bombs and honors deadlineMs cleanly under 400ms", () => {
    const hugeCmapLines = Array.from({ length: 150_000 }, () => "<0000> <FFFF> <0041>").join("\n");
    const cmapText = [
      "/CIDInit /ProcSet findresource begin",
      "12 dict begin begincmap",
      "1 begincodespacerange <0000> <FFFF> endcodespacerange",
      `100 beginbfrange\n${hugeCmapLines}\nendbfrange`,
      "endcmap",
    ].join("\n");
    const cmapCompressed = deflateSync(Buffer.from(cmapText, "latin1"));
    expect(cmapCompressed.byteLength).toBeLessThan(12_000);
    const contentCompressed = deflateSync(Buffer.from("BT /F1 12 Tf 72 720 Td (OK) Tj ET", "latin1"));

    const pdf = buildPdf(
      [
        { num: 1, body: "<< /Type /Catalog /Pages 2 0 R >>" },
        { num: 2, body: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>" },
        {
          num: 3,
          body: "<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 4 0 R >> >> /Contents 6 0 R >>",
        },
        { num: 4, body: "<< /Type /Font /Subtype /Type0 /ToUnicode 5 0 R >>" },
        { num: 5, body: `<< /Length ${cmapCompressed.length} /Filter /FlateDecode >>`, stream: cmapCompressed },
        { num: 6, body: `<< /Length ${contentCompressed.length} /Filter /FlateDecode >>`, stream: contentCompressed },
      ],
      1,
    );

    const start = performance.now();
    const out = extractPdfText(pdf, { deadlineMs: 200 });
    const elapsedMs = performance.now() - start;
    expect(typeof out).toBe("string");
    expect(elapsedMs).toBeLessThan(400);
  });

  it("recovers partial text cleanly from truncated FlateDecode streams", () => {
    const content = Buffer.from(
      `BT /F1 12 Tf 72 720 Td (ANA NH7 Tokyo Confirmed) Tj ET\nBT /F1 12 Tf 0 -18 Td (${"Extra line ".repeat(20)}) Tj ET`,
      "latin1",
    );
    const fullCompressed = deflateSync(content);
    const truncated = fullCompressed.subarray(0, fullCompressed.byteLength - 6);
    const pdf = buildPdf(
      [
        { num: 1, body: "<< /Type /Catalog /Pages 2 0 R >>" },
        { num: 2, body: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>" },
        { num: 3, body: "<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>" },
        { num: 4, body: `<< /Length ${truncated.length} /Filter /FlateDecode >>`, stream: truncated },
      ],
      1,
    );
    expect(extractPdfText(pdf)).toContain("ANA NH7 Tokyo Confirmed");
  });
});

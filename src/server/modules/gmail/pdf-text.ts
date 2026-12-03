import "server-only";
import { constants as zlibConstants, inflateRawSync, inflateSync } from "node:zlib";

export const MAX_PDF_EXTRACT_BYTES = 2 * 1024 * 1024;
export const MAX_PDF_TEXT_CHARS = 4_000;
const MAX_STREAM_DECOMPRESSED_BYTES = 4 * 1024 * 1024;
const MAX_TOTAL_DECOMPRESSED_BYTES = 8 * 1024 * 1024;
const MAX_PDF_OBJECTS = 2_000;
const MAX_PDF_PAGES = 15;
const DEFAULT_DEADLINE_MS = 500;
const MAX_BFRANGE_SPAN = 4_096;
const MAX_CMAP_MAPPINGS = 16_384;

type PdfRef = { kind: "ref"; num: number; gen: number };
type PdfName = { kind: "name"; value: string };
type PdfStr = { kind: "str"; bytes: Buffer };
type PdfHex = { kind: "hex"; hex: string };
type PdfDict = { kind: "dict"; entries: Map<string, PdfVal> };
type PdfArr = { kind: "arr"; items: PdfVal[] };
type PdfVal = PdfRef | PdfName | PdfStr | PdfHex | PdfDict | PdfArr | number | boolean | null;

type PdfObj = {
  num: number;
  gen: number;
  value: PdfVal;
  streamStart: number;
  streamEnd: number;
};

type CMap = {
  byteWidths: number[];
  oneByte: Map<number, string>;
  twoByte: Map<number, string>;
};

type ParseCtx = {
  buf: Buffer;
  latin1: string;
  objects: Map<number, PdfObj>;
  trailers: PdfDict[];
  totalDecompressed: number;
  totalCmapEntries: number;
  deadline: number;
  cmaps: Map<string, CMap | null>;
};

// WinAnsiEncoding high-byte (0x80..0x9F) Unicode mapping for PDFs without ToUnicode CMaps.
const WIN_ANSI_HIGH: Record<number, string> = {
  0x80: "\u20AC",
  0x82: "\u201A",
  0x83: "\u0192",
  0x84: "\u201E",
  0x85: "\u2026",
  0x86: "\u2020",
  0x87: "\u2021",
  0x88: "\u02C6",
  0x89: "\u2030",
  0x8a: "\u0160",
  0x8b: "\u2039",
  0x8c: "\u0152",
  0x8e: "\u017D",
  0x91: "\u2018",
  0x92: "\u2019",
  0x93: "\u201C",
  0x94: "\u201D",
  0x95: "\u2022",
  0x96: "\u2013",
  0x97: "\u2014",
  0x98: "\u02DC",
  0x99: "\u2122",
  0x9a: "\u0161",
  0x9b: "\u203A",
  0x9c: "\u0153",
  0x9e: "\u017E",
  0x9f: "\u0178",
};

function timedOut(ctx: { deadline: number }): boolean {
  return Date.now() > ctx.deadline;
}

function isWs(code: number): boolean {
  return code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d || code === 0x0c || code === 0x00;
}

function isDelim(code: number): boolean {
  return (
    code === 0x28 || // (
    code === 0x29 || // )
    code === 0x3c || // <
    code === 0x3e || // >
    code === 0x5b || // [
    code === 0x5d || // ]
    code === 0x7b || // {
    code === 0x7d || // }
    code === 0x2f || // /
    code === 0x25 // %
  );
}

function skipWsAndComments(src: string, pos: number): number {
  const len = src.length;
  while (pos < len) {
    const ch = src.charCodeAt(pos);
    if (isWs(ch)) {
      pos += 1;
    } else if (ch === 0x25) {
      // % comment until CR or LF
      while (pos < len) {
        const c = src.charCodeAt(pos);
        pos += 1;
        if (c === 0x0a || c === 0x0d) break;
      }
    } else {
      break;
    }
  }
  return pos;
}

function decodePdfName(raw: string): string {
  if (!raw.includes("#")) return raw;
  return raw.replace(/#([0-9a-fA-F]{2})/g, (_m, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
}

function readLiteralString(src: string, start: number): { bytes: Buffer; next: number } {
  // start points at '('
  let pos = start + 1;
  let depth = 1;
  const out: number[] = [];
  const len = src.length;

  while (pos < len && depth > 0) {
    const ch = src.charCodeAt(pos);
    if (ch === 0x5c) {
      // '\'
      pos += 1;
      if (pos >= len) break;
      const esc = src.charCodeAt(pos);
      if (esc === 0x6e) {
        out.push(0x0a);
        pos += 1;
      } else if (esc === 0x72) {
        out.push(0x0d);
        pos += 1;
      } else if (esc === 0x74) {
        out.push(0x09);
        pos += 1;
      } else if (esc === 0x62) {
        out.push(0x08);
        pos += 1;
      } else if (esc === 0x66) {
        out.push(0x0c);
        pos += 1;
      } else if (esc === 0x28 || esc === 0x29 || esc === 0x5c) {
        out.push(esc);
        pos += 1;
      } else if (esc === 0x0d) {
        pos += 1;
        if (pos < len && src.charCodeAt(pos) === 0x0a) pos += 1;
      } else if (esc === 0x0a) {
        pos += 1;
      } else if (esc >= 0x30 && esc <= 0x37) {
        let oct = esc - 0x30;
        pos += 1;
        for (let k = 0; k < 2 && pos < len; k++) {
          const d = src.charCodeAt(pos);
          if (d < 0x30 || d > 0x37) break;
          oct = oct * 8 + (d - 0x30);
          pos += 1;
        }
        out.push(oct & 0xff);
      } else {
        out.push(esc);
        pos += 1;
      }
    } else if (ch === 0x28) {
      depth += 1;
      out.push(ch);
      pos += 1;
    } else if (ch === 0x29) {
      depth -= 1;
      if (depth > 0) out.push(ch);
      pos += 1;
    } else {
      out.push(ch & 0xff);
      pos += 1;
    }
  }
  return { bytes: Buffer.from(out), next: pos };
}

function readHexString(src: string, start: number): { hex: string; next: number } {
  // start points at '<' (not '<<')
  const end = src.indexOf(">", start + 1);
  if (end === -1) return { hex: "", next: src.length };
  const hex = src.slice(start + 1, end).replace(/[^0-9a-fA-F]/g, "");
  return { hex, next: end + 1 };
}

function readTokenWord(src: string, start: number): { word: string; next: number } {
  let pos = start;
  const len = src.length;
  while (pos < len) {
    const ch = src.charCodeAt(pos);
    if (isWs(ch) || isDelim(ch)) break;
    pos += 1;
  }
  return { word: src.slice(start, pos), next: pos };
}

function parsePdfValue(src: string, start: number, depth = 0): { value: PdfVal; next: number } {
  if (depth > 24) return { value: null, next: start };
  let pos = skipWsAndComments(src, start);
  if (pos >= src.length) return { value: null, next: pos };

  const ch = src.charCodeAt(pos);

  // Dictionary << ... >>
  if (ch === 0x3c && src.charCodeAt(pos + 1) === 0x3c) {
    pos += 2;
    const entries = new Map<string, PdfVal>();
    let guard = 0;
    while (pos < src.length && guard++ < 500) {
      pos = skipWsAndComments(src, pos);
      if (pos >= src.length) break;
      if (src.charCodeAt(pos) === 0x3e && src.charCodeAt(pos + 1) === 0x3e) {
        pos += 2;
        break;
      }
      if (src.charCodeAt(pos) !== 0x2f) {
        const tok = readTokenWord(src, pos);
        pos = tok.next > pos ? tok.next : pos + 1;
        continue;
      }
      const keyTok = readTokenWord(src, pos + 1);
      const key = decodePdfName(keyTok.word);
      pos = keyTok.next;
      const valRes = parsePdfValue(src, pos, depth + 1);
      entries.set(key, valRes.value);
      pos = valRes.next;
    }
    return { value: { kind: "dict", entries }, next: pos };
  }

  // Hex string <...>
  if (ch === 0x3c) {
    const h = readHexString(src, pos);
    return { value: { kind: "hex", hex: h.hex }, next: h.next };
  }

  // Array [...]
  if (ch === 0x5b) {
    pos += 1;
    const items: PdfVal[] = [];
    let guard = 0;
    while (pos < src.length && guard++ < 4_000) {
      pos = skipWsAndComments(src, pos);
      if (pos >= src.length) break;
      if (src.charCodeAt(pos) === 0x5d) {
        pos += 1;
        break;
      }
      const prev = pos;
      const itemRes = parsePdfValue(src, pos, depth + 1);
      items.push(itemRes.value);
      pos = itemRes.next > prev ? itemRes.next : prev + 1;
    }
    return { value: { kind: "arr", items }, next: pos };
  }

  // Literal string (...)
  if (ch === 0x28) {
    const s = readLiteralString(src, pos);
    return { value: { kind: "str", bytes: s.bytes }, next: s.next };
  }

  // Name /...
  if (ch === 0x2f) {
    const tok = readTokenWord(src, pos + 1);
    return { value: { kind: "name", value: decodePdfName(tok.word) }, next: tok.next };
  }

  // Word / number / ref / keyword
  const tok = readTokenWord(src, pos);
  if (tok.next === pos) return { value: null, next: pos + 1 };
  const word = tok.word;
  if (word === "true") return { value: true, next: tok.next };
  if (word === "false") return { value: false, next: tok.next };
  if (word === "null") return { value: null, next: tok.next };

  if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(word)) {
    const num = Number(word);
    // Check for indirect reference: N G R
    if (Number.isInteger(num) && num >= 0) {
      const p1 = skipWsAndComments(src, tok.next);
      const tok2 = readTokenWord(src, p1);
      if (/^\d+$/.test(tok2.word)) {
        const p2 = skipWsAndComments(src, tok2.next);
        const tok3 = readTokenWord(src, p2);
        if (tok3.word === "R") {
          return {
            value: { kind: "ref", num, gen: Number.parseInt(tok2.word, 10) },
            next: tok3.next,
          };
        }
      }
    }
    return { value: Number.isFinite(num) ? num : 0, next: tok.next };
  }

  return { value: null, next: tok.next };
}

function asDict(val: PdfVal | undefined): PdfDict | null {
  return val && typeof val === "object" && "kind" in val && val.kind === "dict" ? val : null;
}

function asArr(val: PdfVal | undefined): PdfArr | null {
  return val && typeof val === "object" && "kind" in val && val.kind === "arr" ? val : null;
}

function asName(val: PdfVal | undefined): string | null {
  return val && typeof val === "object" && "kind" in val && val.kind === "name" ? val.value : null;
}

function asRef(val: PdfVal | undefined): PdfRef | null {
  return val && typeof val === "object" && "kind" in val && val.kind === "ref" ? val : null;
}

function asInt(val: PdfVal | undefined): number | null {
  return typeof val === "number" && Number.isInteger(val) ? val : null;
}

function deref(ctx: ParseCtx, val: PdfVal | undefined): PdfVal | undefined {
  let cur = val;
  for (let i = 0; i < 6; i++) {
    const r = asRef(cur);
    if (!r) return cur;
    const obj = ctx.objects.get(r.num);
    if (!obj) return undefined;
    cur = obj.value;
  }
  return undefined;
}

function derefObj(ctx: ParseCtx, val: PdfVal | undefined): PdfObj | null {
  const r = asRef(val);
  if (!r) return null;
  return ctx.objects.get(r.num) ?? null;
}

function scanPdfObjects(ctx: ParseCtx): boolean {
  const src = ctx.latin1;
  const len = src.length;
  const objRe = /\b(\d+)\s+(\d+)\s+obj\b/g;
  let pos = 0;

  while (pos < len && ctx.objects.size < MAX_PDF_OBJECTS) {
    if (timedOut(ctx)) break;

    objRe.lastIndex = pos;
    const objMatch = objRe.exec(src);
    const trailerIdx = src.indexOf("trailer", pos);

    if (trailerIdx !== -1 && (!objMatch || trailerIdx < objMatch.index)) {
      const afterTrailer = skipWsAndComments(src, trailerIdx + 7);
      if (src.charCodeAt(afterTrailer) === 0x3c && src.charCodeAt(afterTrailer + 1) === 0x3c) {
        const parsedTrailer = parsePdfValue(src, afterTrailer);
        const dict = asDict(parsedTrailer.value);
        if (dict) {
          if (dict.entries.has("Encrypt") && dict.entries.get("Encrypt") !== null) {
            return false;
          }
          ctx.trailers.push(dict);
        }
        pos = Math.max(parsedTrailer.next, trailerIdx + 7);
        continue;
      }
      pos = trailerIdx + 7;
      continue;
    }

    if (!objMatch) break;

    const matchPos = objMatch.index;
    const num = Number.parseInt(objMatch[1]!, 10);
    const gen = Number.parseInt(objMatch[2]!, 10);
    let bodyPos = matchPos + objMatch[0].length;

    const parsedVal = parsePdfValue(src, bodyPos);
    bodyPos = skipWsAndComments(src, parsedVal.next);

    let streamStart = -1;
    let streamEnd = -1;

    if (src.startsWith("stream", bodyPos)) {
      let sStart = bodyPos + 6;
      if (src.charCodeAt(sStart) === 0x0d && src.charCodeAt(sStart + 1) === 0x0a) {
        sStart += 2;
      } else if (src.charCodeAt(sStart) === 0x0a || src.charCodeAt(sStart) === 0x0d) {
        sStart += 1;
      }

      const dict = asDict(parsedVal.value);
      const declaredLen = dict ? asInt(dict.entries.get("Length")) : null;
      let resolvedEnd = -1;
      let nextPos = -1;

      if (declaredLen !== null && declaredLen >= 0 && sStart + declaredLen <= len) {
        const probe = skipWsAndComments(src, sStart + declaredLen);
        if (src.startsWith("endstream", probe)) {
          resolvedEnd = sStart + declaredLen;
          nextPos = probe + 9;
        }
      }

      if (resolvedEnd === -1) {
        const endStreamIdx = src.indexOf("endstream", sStart);
        if (endStreamIdx !== -1) {
          let trimEnd = endStreamIdx;
          if (trimEnd > sStart && src.charCodeAt(trimEnd - 1) === 0x0a) trimEnd -= 1;
          if (trimEnd > sStart && src.charCodeAt(trimEnd - 1) === 0x0d) trimEnd -= 1;
          resolvedEnd = trimEnd;
          nextPos = endStreamIdx + 9;
        } else {
          resolvedEnd = len;
          nextPos = len;
        }
      }

      streamStart = sStart;
      streamEnd = resolvedEnd;
      pos = nextPos;
    } else {
      pos = bodyPos;
    }

    const endObjIdx = src.indexOf("endobj", pos);
    if (endObjIdx !== -1 && endObjIdx - pos < 4096) {
      pos = endObjIdx + 6;
    }

    const dict = asDict(parsedVal.value);
    if (dict && asName(dict.entries.get("Type")) === "XRef") {
      if (dict.entries.has("Encrypt") && dict.entries.get("Encrypt") !== null) {
        return false;
      }
      ctx.trailers.push(dict);
    }
    if (dict && asName(dict.entries.get("Filter")) === "Standard" && dict.entries.has("O") && dict.entries.has("U")) {
      return false;
    }

    ctx.objects.set(num, { num, gen, value: parsedVal.value, streamStart, streamEnd });
  }

  return true;
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function unfilterPngPredictor(data: Buffer, columns: number, colors: number, bpc: number): Buffer | null {
  if (columns <= 0 || colors <= 0 || bpc <= 0) return data;
  const bpp = Math.max(1, Math.ceil((colors * bpc) / 8));
  const rowLen = Math.ceil((columns * colors * bpc) / 8);
  const stride = rowLen + 1;
  if (rowLen <= 0 || data.length < stride) return data;

  const rowCount = Math.floor(data.length / stride);
  const out = Buffer.allocUnsafe(rowCount * rowLen);
  let prevRow: Buffer | null = null;

  for (let r = 0; r < rowCount; r++) {
    const srcOff = r * stride;
    const dstOff = r * rowLen;
    const filterType = data[srcOff] ?? 0;

    for (let i = 0; i < rowLen; i++) {
      const raw = data[srcOff + 1 + i] ?? 0;
      const left = i >= bpp ? (out[dstOff + i - bpp] ?? 0) : 0;
      const up = prevRow ? (prevRow[i] ?? 0) : 0;
      const upLeft = prevRow && i >= bpp ? (prevRow[i - bpp] ?? 0) : 0;

      let val: number;
      if (filterType === 0) val = raw;
      else if (filterType === 1) val = (raw + left) & 0xff;
      else if (filterType === 2) val = (raw + up) & 0xff;
      else if (filterType === 3) val = (raw + ((left + up) >> 1)) & 0xff;
      else if (filterType === 4) val = (raw + paethPredictor(left, up, upLeft)) & 0xff;
      else return null;

      out[dstOff + i] = val;
    }
    prevRow = out.subarray(dstOff, dstOff + rowLen);
  }
  return out;
}

function decodeStream(ctx: ParseCtx, obj: PdfObj): Buffer | null {
  if (obj.streamStart < 0 || obj.streamEnd < obj.streamStart || timedOut(ctx)) return null;
  const raw = ctx.buf.subarray(obj.streamStart, obj.streamEnd);
  const dict = asDict(obj.value);
  const filterVal = dict ? deref(ctx, dict.entries.get("Filter")) : undefined;

  const filters: string[] = [];
  const fName = asName(filterVal);
  const fArr = asArr(filterVal);
  if (fName) {
    filters.push(fName);
  } else if (fArr) {
    for (const item of fArr.items) {
      const n = asName(deref(ctx, item));
      if (n) filters.push(n);
    }
  }

  let data: Buffer;
  if (filters.length === 0) {
    if (raw.byteLength > MAX_STREAM_DECOMPRESSED_BYTES) return null;
    if (ctx.totalDecompressed + raw.byteLength > MAX_TOTAL_DECOMPRESSED_BYTES) return null;
    ctx.totalDecompressed += raw.byteLength;
    data = raw;
  } else if (filters.length === 1 && (filters[0] === "FlateDecode" || filters[0] === "Fl")) {
    const remaining = MAX_TOTAL_DECOMPRESSED_BYTES - ctx.totalDecompressed;
    if (remaining <= 0) return null;
    const maxOutputLength = Math.min(MAX_STREAM_DECOMPRESSED_BYTES, remaining);
    try {
      data = inflateSync(raw, { maxOutputLength });
    } catch {
      try {
        data = inflateSync(raw, { maxOutputLength, finishFlush: zlibConstants.Z_SYNC_FLUSH });
      } catch {
        try {
          data = inflateRawSync(raw, { maxOutputLength });
        } catch {
          try {
            data = inflateRawSync(raw, { maxOutputLength, finishFlush: zlibConstants.Z_SYNC_FLUSH });
          } catch {
            return null;
          }
        }
      }
    }
    ctx.totalDecompressed += data.byteLength;
  } else {
    return null;
  }

  if (dict) {
    let parmsVal = deref(ctx, dict.entries.get("DecodeParms"));
    const parmsArr = asArr(parmsVal);
    if (parmsArr && parmsArr.items.length > 0) {
      parmsVal = deref(ctx, parmsArr.items[0]);
    }
    const parms = asDict(parmsVal);
    if (parms) {
      const predictor = asInt(deref(ctx, parms.entries.get("Predictor"))) ?? 1;
      if (predictor >= 10) {
        const columns = asInt(deref(ctx, parms.entries.get("Columns"))) ?? 1;
        const colors = asInt(deref(ctx, parms.entries.get("Colors"))) ?? 1;
        const bpc = asInt(deref(ctx, parms.entries.get("BitsPerComponent"))) ?? 8;
        const unfiltered = unfilterPngPredictor(data, columns, colors, bpc);
        if (!unfiltered) return null;
        data = unfiltered;
      }
    }
  }

  return data;
}

function expandObjStms(ctx: ParseCtx): void {
  const objStms = [...ctx.objects.values()].filter((obj) => {
    const dict = asDict(obj.value);
    return dict && asName(dict.entries.get("Type")) === "ObjStm";
  });

  for (const stm of objStms) {
    if (ctx.objects.size >= MAX_PDF_OBJECTS || timedOut(ctx)) break;
    const dict = asDict(stm.value);
    if (!dict) continue;
    const count = asInt(deref(ctx, dict.entries.get("N")));
    const first = asInt(deref(ctx, dict.entries.get("First")));
    if (count === null || first === null || count <= 0 || first < 0) continue;

    const decoded = decodeStream(ctx, stm);
    if (!decoded || first > decoded.length) continue;

    const header = decoded.subarray(0, first).toString("latin1");
    const nums = header.trim().split(/\s+/);
    const entries: Array<{ objNum: number; offset: number }> = [];
    for (let i = 0; i + 1 < nums.length && entries.length < count; i += 2) {
      const objNum = Number.parseInt(nums[i]!, 10);
      const offset = Number.parseInt(nums[i + 1]!, 10);
      if (Number.isInteger(objNum) && Number.isInteger(offset) && offset >= 0) {
        entries.push({ objNum, offset });
      }
    }

    const bodyStr = decoded.subarray(first).toString("latin1");
    for (let i = 0; i < entries.length && ctx.objects.size < MAX_PDF_OBJECTS; i++) {
      const cur = entries[i]!;
      if (ctx.objects.has(cur.objNum)) continue;
      const nextOff = i + 1 < entries.length ? entries[i + 1]!.offset : bodyStr.length;
      if (cur.offset > bodyStr.length || nextOff < cur.offset) continue;
      const slice = bodyStr.slice(cur.offset, Math.min(nextOff, bodyStr.length));
      const parsed = parsePdfValue(slice, 0);
      ctx.objects.set(cur.objNum, {
        num: cur.objNum,
        gen: 0,
        value: parsed.value,
        streamStart: -1,
        streamEnd: -1,
      });
    }
  }
}

function decodeUtf16BeHex(hex: string): string {
  const clean = hex.length % 2 === 0 ? hex : `${hex}0`;
  if (clean.length === 0) return "";
  if (clean.length === 2) {
    return String.fromCharCode(Number.parseInt(clean, 16));
  }
  let out = "";
  for (let i = 0; i + 3 < clean.length; i += 4) {
    out += String.fromCharCode(Number.parseInt(clean.slice(i, i + 4), 16));
  }
  return out;
}

function incrementHexCode(hex: string, delta: number): string {
  if (hex.length <= 4) {
    const val = (Number.parseInt(hex, 16) + delta) & 0xffff;
    return val.toString(16).padStart(hex.length, "0");
  }
  // Increment last 16-bit unit (e.g. surrogate pair or multi-char string)
  const prefix = hex.slice(0, hex.length - 4);
  const tail = hex.slice(hex.length - 4);
  const val = (Number.parseInt(tail, 16) + delta) & 0xffff;
  return prefix + val.toString(16).padStart(4, "0");
}

function parseToUnicodeCMap(ctx: ParseCtx, raw: Buffer): CMap {
  const text = raw.toString("latin1");
  const oneByte = new Map<number, string>();
  const twoByte = new Map<number, string>();
  const widthSet = new Set<number>();
  let localEntries = 0;

  const canAdd = () => localEntries < MAX_CMAP_MAPPINGS && ctx.totalCmapEntries < MAX_CMAP_MAPPINGS && !timedOut(ctx);

  const setMapping = (srcHex: string, dst: string) => {
    if (!canAdd()) return;
    const code = Number.parseInt(srcHex, 16);
    if (!Number.isFinite(code)) return;
    if (srcHex.length <= 2) {
      if (!oneByte.has(code)) {
        localEntries += 1;
        ctx.totalCmapEntries += 1;
      }
      oneByte.set(code, dst);
      widthSet.add(1);
    } else {
      if (!twoByte.has(code)) {
        localEntries += 1;
        ctx.totalCmapEntries += 1;
      }
      twoByte.set(code, dst);
      widthSet.add(2);
    }
  };

  // codespacerange
  const csMatches = text.matchAll(/begincodespacerange\b([\s\S]*?)endcodespacerange/g);
  for (const m of csMatches) {
    if (timedOut(ctx)) break;
    const tokens = [...m[1]!.matchAll(/<([0-9a-fA-F]+)>/g)].map((t) => t[1]!);
    for (let i = 0; i + 1 < tokens.length; i += 2) {
      const len = Math.max(1, Math.ceil(tokens[i]!.length / 2));
      if (len === 1 || len === 2) widthSet.add(len);
    }
  }

  // bfchar
  const bfCharMatches = text.matchAll(/beginbfchar\b([\s\S]*?)endbfchar/g);
  for (const m of bfCharMatches) {
    if (!canAdd()) break;
    const pairMatches = m[1]!.matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g);
    for (const p of pairMatches) {
      if (!canAdd()) break;
      setMapping(p[1]!, decodeUtf16BeHex(p[2]!));
    }
  }

  // bfrange
  const bfRangeMatches = text.matchAll(/beginbfrange\b([\s\S]*?)endbfrange/g);
  for (const m of bfRangeMatches) {
    if (!canAdd()) break;
    const block = m[1]!;
    const rangeRe = /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(?:<([0-9a-fA-F]+)>|\[([^\]]*)\])/g;
    for (const r of block.matchAll(rangeRe)) {
      if (!canAdd()) break;
      const startHex = r[1]!;
      const endHex = r[2]!;
      const startCode = Number.parseInt(startHex, 16);
      const endCode = Number.parseInt(endHex, 16);
      if (!Number.isFinite(startCode) || !Number.isFinite(endCode) || endCode < startCode) continue;
      const span = Math.min(endCode - startCode + 1, MAX_BFRANGE_SPAN);
      if (r[3] !== undefined) {
        const dstStartHex = r[3];
        for (let i = 0; i < span; i++) {
          if (!canAdd()) break;
          const srcHex = (startCode + i).toString(16).padStart(startHex.length, "0");
          setMapping(srcHex, decodeUtf16BeHex(incrementHexCode(dstStartHex, i)));
        }
      } else if (r[4] !== undefined) {
        const arrHex = [...r[4].matchAll(/<([0-9a-fA-F]+)>/g)].map((x) => x[1]!);
        for (let i = 0; i < span && i < arrHex.length; i++) {
          if (!canAdd()) break;
          const srcHex = (startCode + i).toString(16).padStart(startHex.length, "0");
          setMapping(srcHex, decodeUtf16BeHex(arrHex[i]!));
        }
      }
    }
  }

  const byteWidths = [...widthSet].sort((a, b) => b - a);
  return { byteWidths, oneByte, twoByte };
}

function decodeWinAnsiBytes(bytes: Buffer): string {
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    let out = "";
    for (let i = 2; i + 1 < bytes.length; i += 2) {
      out += String.fromCharCode((bytes[i]! << 8) | bytes[i + 1]!);
    }
    return out;
  }
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i]!;
    if (b >= 0x80 && b <= 0x9f && WIN_ANSI_HIGH[b]) {
      out += WIN_ANSI_HIGH[b];
    } else if (b >= 0x20 || b === 0x0a || b === 0x0d || b === 0x09) {
      out += String.fromCharCode(b);
    }
  }
  return out;
}

function decodeBytesWithCMap(bytes: Buffer, cmap: CMap | null | undefined): string {
  if (bytes.length === 0) return "";
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return decodeWinAnsiBytes(bytes);
  }
  if (!cmap || (cmap.oneByte.size === 0 && cmap.twoByte.size === 0)) {
    return decodeWinAnsiBytes(bytes);
  }

  const preferTwo = cmap.twoByte.size > 0 && (cmap.oneByte.size === 0 || bytes.length % 2 === 0);
  if (preferTwo && bytes.length >= 2) {
    let out = "";
    let i = 0;
    let matchedAny = false;
    while (i + 1 < bytes.length) {
      const code2 = (bytes[i]! << 8) | bytes[i + 1]!;
      const mapped2 = cmap.twoByte.get(code2);
      if (mapped2 !== undefined) {
        out += mapped2;
        matchedAny = true;
        i += 2;
        continue;
      }
      const mapped1 = cmap.oneByte.get(bytes[i]!);
      if (mapped1 !== undefined) {
        out += mapped1;
        matchedAny = true;
        i += 1;
        continue;
      }
      // Unmapped 2-byte glyph in a 2-byte CMap
      if (cmap.oneByte.size === 0) {
        if (bytes[i] === 0 && bytes[i + 1]! >= 0x20 && bytes[i + 1]! <= 0x7e) {
          out += String.fromCharCode(bytes[i + 1]!);
        }
        i += 2;
      } else {
        out += decodeWinAnsiBytes(bytes.subarray(i, i + 1));
        i += 1;
      }
    }
    if (i < bytes.length) {
      const last = cmap.oneByte.get(bytes[i]!);
      out += last !== undefined ? last : decodeWinAnsiBytes(bytes.subarray(i));
    }
    if (matchedAny || cmap.oneByte.size === 0) return out;
  }

  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i]!;
    const mapped = cmap.oneByte.get(b);
    if (mapped !== undefined) {
      out += mapped;
    } else {
      out += decodeWinAnsiBytes(bytes.subarray(i, i + 1));
    }
  }
  return out;
}

function mergeResourceDicts(ctx: ParseCtx, parent: PdfDict | null, child: PdfDict | null): PdfDict | null {
  if (!parent) return child;
  if (!child) return parent;
  const merged = new Map(parent.entries);
  for (const [k, v] of child.entries) {
    if (k === "Font" || k === "XObject") {
      const prevSub = asDict(deref(ctx, merged.get(k)));
      const nextSub = asDict(deref(ctx, v));
      if (prevSub && nextSub) {
        const subMerged = new Map(prevSub.entries);
        for (const [sk, sv] of nextSub.entries) subMerged.set(sk, sv);
        merged.set(k, { kind: "dict", entries: subMerged });
        continue;
      }
    }
    merged.set(k, v);
  }
  return { kind: "dict", entries: merged };
}

function resolveFontsFromResources(ctx: ParseCtx, resources: PdfDict | null): Map<string, CMap | null> {
  const fonts = new Map<string, CMap | null>();
  if (!resources) return fonts;
  const fontDictVal = deref(ctx, resources.entries.get("Font"));
  const fontDict = asDict(fontDictVal);
  if (!fontDict) return fonts;

  for (const [fontName, fontRefOrDict] of fontDict.entries) {
    if (timedOut(ctx)) break;
    const fontObj = asDict(deref(ctx, fontRefOrDict));
    if (!fontObj) continue;
    const toUnicodeRef = fontObj.entries.get("ToUnicode");
    if (!toUnicodeRef) continue;
    const cacheKey = asRef(toUnicodeRef) ? `ref:${asRef(toUnicodeRef)!.num}` : "";
    if (cacheKey && ctx.cmaps.has(cacheKey)) {
      fonts.set(fontName, ctx.cmaps.get(cacheKey) ?? null);
      continue;
    }
    const streamObj = derefObj(ctx, toUnicodeRef);
    if (!streamObj) continue;
    const decoded = decodeStream(ctx, streamObj);
    const cmap = decoded ? parseToUnicodeCMap(ctx, decoded) : null;
    if (cacheKey) ctx.cmaps.set(cacheKey, cmap);
    fonts.set(fontName, cmap);
  }
  return fonts;
}

type PageTarget = {
  dict: PdfDict;
  resources: PdfDict | null;
};

function collectPages(ctx: ParseCtx): PageTarget[] {
  const pages: PageTarget[] = [];
  const visited = new Set<number>();

  let rootRef: PdfRef | null = null;
  for (const tr of ctx.trailers) {
    const r = asRef(tr.entries.get("Root"));
    if (r) {
      rootRef = r;
      break;
    }
  }
  if (!rootRef) {
    for (const obj of ctx.objects.values()) {
      const d = asDict(obj.value);
      if (d && asName(d.entries.get("Type")) === "Catalog") {
        rootRef = { kind: "ref", num: obj.num, gen: obj.gen };
        break;
      }
    }
  }

  const walkNode = (nodeVal: PdfVal | undefined, inheritedResources: PdfDict | null, objNum?: number) => {
    if (pages.length >= MAX_PDF_PAGES || timedOut(ctx)) return;
    if (objNum !== undefined) {
      if (visited.has(objNum)) return;
      visited.add(objNum);
    }
    const dict = asDict(deref(ctx, nodeVal));
    if (!dict) return;
    const nodeResources = asDict(deref(ctx, dict.entries.get("Resources")));
    const mergedResources = mergeResourceDicts(ctx, inheritedResources, nodeResources);
    const nodeType = asName(dict.entries.get("Type"));

    if (nodeType === "Page" || (!dict.entries.has("Kids") && dict.entries.has("Contents"))) {
      pages.push({ dict, resources: mergedResources });
      return;
    }

    const kids = asArr(deref(ctx, dict.entries.get("Kids")));
    if (!kids) return;
    for (const kid of kids.items) {
      if (pages.length >= MAX_PDF_PAGES || timedOut(ctx)) break;
      const ref = asRef(kid);
      walkNode(kid, mergedResources, ref?.num);
    }
  };

  if (rootRef) {
    const catalog = asDict(deref(ctx, rootRef));
    const pagesVal = catalog?.entries.get("Pages");
    const pagesRef = asRef(pagesVal);
    if (pagesVal) walkNode(pagesVal, null, pagesRef?.num);
  }

  if (pages.length === 0) {
    for (const obj of ctx.objects.values()) {
      if (pages.length >= MAX_PDF_PAGES || timedOut(ctx)) break;
      const d = asDict(obj.value);
      if (d && asName(d.entries.get("Type")) === "Page") {
        const res = asDict(deref(ctx, d.entries.get("Resources")));
        pages.push({ dict: d, resources: res });
      }
    }
  }

  return pages;
}

type StreamOp = {
  op: string;
  args: PdfVal[];
};

function tokenizeContentStream(streamText: string, ctx: ParseCtx): StreamOp[] {
  const ops: StreamOp[] = [];
  let args: PdfVal[] = [];
  let pos = 0;
  const len = streamText.length;

  while (pos < len) {
    if (timedOut(ctx)) break;
    pos = skipWsAndComments(streamText, pos);
    if (pos >= len) break;

    const ch = streamText.charCodeAt(pos);
    if (ch === 0x28 || ch === 0x3c || ch === 0x5b || ch === 0x2f) {
      const prev = pos;
      const res = parsePdfValue(streamText, pos);
      args.push(res.value);
      pos = res.next > prev ? res.next : prev + 1;
      continue;
    }

    const tok = readTokenWord(streamText, pos);
    if (tok.next === pos) {
      pos += 1;
      continue;
    }
    pos = tok.next;
    const word = tok.word;

    if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(word)) {
      args.push(Number(word));
    } else if (word === "true") {
      args.push(true);
    } else if (word === "false") {
      args.push(false);
    } else if (word === "null") {
      args.push(null);
    } else {
      ops.push({ op: word, args });
      args = [];
    }
  }

  return ops;
}

function pdfValToBuffer(val: PdfVal | undefined): Buffer | null {
  if (!val || typeof val !== "object" || !("kind" in val)) return null;
  if (val.kind === "str") return val.bytes;
  if (val.kind === "hex") {
    const clean = val.hex.length % 2 === 1 ? `${val.hex}0` : val.hex;
    return Buffer.from(clean, "hex");
  }
  return null;
}

function appendSpaceIfNeeded(out: string[]): void {
  const last = out.length > 0 ? out[out.length - 1]! : "";
  if (last.length > 0 && !/\s$/.test(last)) {
    out.push(" ");
  }
}

function appendNewlineIfNeeded(out: string[]): void {
  const last = out.length > 0 ? out[out.length - 1]! : "";
  if (last.length > 0 && !last.endsWith("\n")) {
    out.push("\n");
  }
}

function walkContentStream(
  ctx: ParseCtx,
  streamBytes: Buffer,
  resources: PdfDict | null,
  fonts: Map<string, CMap | null>,
  out: string[],
  outLen: { count: number },
  maxChars: number,
  depth = 0,
): void {
  if (timedOut(ctx) || outLen.count >= maxChars * 2) return;
  const ops = tokenizeContentStream(streamBytes.toString("latin1"), ctx);

  let activeFont: CMap | null | undefined = undefined;
  let leading = 0;
  let lineX = 0;
  let lineY = 0;
  let hasPos = false;

  const emitText = (txt: string) => {
    if (!txt) return;
    out.push(txt);
    outLen.count += txt.length;
  };

  for (const { op, args } of ops) {
    if (timedOut(ctx) || outLen.count >= maxChars * 2) break;

    if (op === "BT") {
      lineX = 0;
      lineY = 0;
      hasPos = false;
    } else if (op === "ET") {
      appendNewlineIfNeeded(out);
      hasPos = false;
    } else if (op === "Tf") {
      const fName = asName(args[0]);
      activeFont = fName ? fonts.get(fName) : undefined;
    } else if (op === "TL") {
      const tl = typeof args[0] === "number" ? args[0] : 0;
      leading = tl;
    } else if (op === "Td" || op === "TD") {
      const tx = typeof args[0] === "number" ? args[0] : 0;
      const ty = typeof args[1] === "number" ? args[1] : 0;
      if (op === "TD") leading = -ty;
      lineX += tx;
      lineY += ty;
      if (hasPos) {
        if (Math.abs(ty) > 1.5) {
          appendNewlineIfNeeded(out);
        } else if (tx > 0.5) {
          appendSpaceIfNeeded(out);
        }
      }
      hasPos = true;
    } else if (op === "Tm") {
      const nextX = typeof args[4] === "number" ? args[4] : 0;
      const nextY = typeof args[5] === "number" ? args[5] : 0;
      if (hasPos) {
        if (Math.abs(nextY - lineY) > 1.5) {
          appendNewlineIfNeeded(out);
        } else if (nextX - lineX > 1) {
          appendSpaceIfNeeded(out);
        }
      }
      lineX = nextX;
      lineY = nextY;
      hasPos = true;
    } else if (op === "T*") {
      lineY -= leading;
      appendNewlineIfNeeded(out);
    } else if (op === "Tj") {
      const bytes = pdfValToBuffer(args[0]);
      if (bytes) emitText(decodeBytesWithCMap(bytes, activeFont));
    } else if (op === "TJ") {
      const arr = asArr(args[0]);
      if (arr) {
        for (const item of arr.items) {
          if (typeof item === "number") {
            if (item < -120) appendSpaceIfNeeded(out);
          } else {
            const bytes = pdfValToBuffer(item);
            if (bytes) emitText(decodeBytesWithCMap(bytes, activeFont));
          }
        }
      }
    } else if (op === "'") {
      appendNewlineIfNeeded(out);
      const bytes = pdfValToBuffer(args[0]);
      if (bytes) emitText(decodeBytesWithCMap(bytes, activeFont));
    } else if (op === '"') {
      appendNewlineIfNeeded(out);
      const bytes = pdfValToBuffer(args[2]);
      if (bytes) emitText(decodeBytesWithCMap(bytes, activeFont));
    } else if (op === "Do" && depth < 1) {
      const xName = asName(args[0]);
      if (!xName || !resources) continue;
      const xObjDict = asDict(deref(ctx, resources.entries.get("XObject")));
      const xObj = xObjDict ? derefObj(ctx, xObjDict.entries.get(xName)) : null;
      const xDict = xObj ? asDict(xObj.value) : null;
      if (xObj && xDict && asName(xDict.entries.get("Subtype")) === "Form") {
        const formBytes = decodeStream(ctx, xObj);
        if (formBytes && formBytes.length > 0) {
          const formResources = mergeResourceDicts(ctx, resources, asDict(deref(ctx, xDict.entries.get("Resources"))));
          const formFonts = resolveFontsFromResources(ctx, formResources);
          walkContentStream(ctx, formBytes, formResources, formFonts, out, outLen, maxChars, depth + 1);
        }
      }
    }
  }
}

function normalizeExtractedText(raw: string, maxChars: number): string {
  const normalized = raw
    .replace(/\r\n?/g, "\n")
    .replace(/\u00a0/g, " ")
    .split("\n")
    .map((line) => line.replace(/[ \t\f\v]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  if (normalized.length <= maxChars) return normalized;
  return normalized.slice(0, maxChars).trimEnd();
}

/**
 * Pure-TypeScript + `node:zlib` in-memory PDF text extractor (GMAIL-7).
 * Enforces strict size (2 MB), decompression (4 MB/stream, 8 MB total), object (2,000),
 * page (15), wall-clock (500 ms), and output character (4,000) limits.
 * Never throws and never writes to disk; returns `""` on non-PDF, encrypted, or corrupt inputs.
 */
export function extractPdfText(pdfBytes: Buffer, options: { maxChars?: number; deadlineMs?: number } = {}): string {
  try {
    if (!Buffer.isBuffer(pdfBytes) || pdfBytes.byteLength === 0 || pdfBytes.byteLength > MAX_PDF_EXTRACT_BYTES) {
      return "";
    }
    if (pdfBytes.subarray(0, 1024).indexOf("%PDF-") === -1) {
      return "";
    }

    const maxChars = Math.max(1, Math.min(20_000, options.maxChars ?? MAX_PDF_TEXT_CHARS));
    const deadlineMs = Math.max(10, options.deadlineMs ?? DEFAULT_DEADLINE_MS);

    const ctx: ParseCtx = {
      buf: pdfBytes,
      latin1: pdfBytes.toString("latin1"),
      objects: new Map(),
      trailers: [],
      totalDecompressed: 0,
      totalCmapEntries: 0,
      deadline: Date.now() + deadlineMs,
      cmaps: new Map(),
    };

    if (!scanPdfObjects(ctx)) {
      return "";
    }

    expandObjStms(ctx);

    // Re-check trailers/catalogs for /Encrypt after ObjStm expansion
    for (const tr of ctx.trailers) {
      if (tr.entries.has("Encrypt") && tr.entries.get("Encrypt") !== null) {
        return "";
      }
    }

    const pages = collectPages(ctx);
    const out: string[] = [];
    const outLen = { count: 0 };

    for (const page of pages) {
      if (timedOut(ctx) || outLen.count >= maxChars * 2) break;
      const contentsVal = page.dict.entries.get("Contents");
      if (!contentsVal) continue;

      const streamObjs: PdfObj[] = [];
      const resolvedContents = deref(ctx, contentsVal);
      const arr = asArr(resolvedContents);
      if (arr) {
        for (const item of arr.items) {
          const o = derefObj(ctx, item);
          if (o) streamObjs.push(o);
        }
      } else {
        const o = derefObj(ctx, contentsVal);
        if (o && o.streamStart >= 0) streamObjs.push(o);
      }

      if (streamObjs.length === 0) continue;
      const fonts = resolveFontsFromResources(ctx, page.resources);
      const chunks: Buffer[] = [];
      for (const sObj of streamObjs) {
        if (timedOut(ctx)) break;
        const decoded = decodeStream(ctx, sObj);
        if (decoded && decoded.length > 0) chunks.push(decoded);
      }
      if (chunks.length === 0) continue;
      const combined = chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks.flatMap((c) => [c, Buffer.from("\n")]));
      walkContentStream(ctx, combined, page.resources, fonts, out, outLen, maxChars, 0);
      appendNewlineIfNeeded(out);
    }

    return normalizeExtractedText(out.join(""), maxChars);
  } catch {
    return "";
  }
}

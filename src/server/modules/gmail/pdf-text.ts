import "server-only";
import { constants as zlibConstants, inflateRawSync, inflateSync } from "node:zlib";

export const [MAX_PDF_EXTRACT_BYTES, MAX_PDF_TEXT_CHARS] = [2 * 1024 * 1024, 4_000];
const [MAX_STREAM_BYTES, MAX_TOTAL_BYTES] = [4 * 1024 * 1024, 8 * 1024 * 1024];
const [MAX_OBJECTS, MAX_PAGES, MAX_CMAP, MAX_BFRANGE] = [2_000, 15, 16_384, 4_096];

type PdfDict = Map<string, PdfVal>;
type PdfVal = { r: number } | { n: string } | { h: string } | Buffer | PdfDict | PdfVal[] | number | boolean | null;
type PdfObj = { num: number; value: PdfVal; sStart: number; sEnd: number };
type CMap = { one: Map<number, string>; two: Map<number, string> };
type Ctx = {
  buf: Buffer;
  latin1: string;
  objs: Map<number, PdfObj>;
  trailers: PdfDict[];
  totalBytes: number;
  cmapCount: number;
  deadline: number;
  cmaps: Map<string, CMap | null>;
};

const WIN_ANSI_HIGH =
  "\u20AC\0\u201A\u0192\u201E\u2026\u2020\u2021\u02C6\u2030\u0160\u2039\u0152\0\u017D\0\0\u2018\u2019\u201C\u201D\u2022\u2013\u2014\u02DC\u2122\u0161\u203A\u0153\0\u017E\u0178";
const ESC: Record<number, number> = { 0x6e: 0x0a, 0x72: 0x0d, 0x74: 0x09, 0x62: 0x08, 0x66: 0x0c };
const DELIMS = new Set([0x28, 0x29, 0x3c, 0x3e, 0x5b, 0x5d, 0x7b, 0x7d, 0x2f, 0x25]);

const timedOut = (c: Ctx) => Date.now() > c.deadline;
const isWs = (c: number) => c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d || c === 0x0c || c === 0x00;
const asDict = (v: PdfVal | undefined): PdfDict | null => (v instanceof Map ? v : null);
const asArr = (v: PdfVal | undefined): PdfVal[] | null => (Array.isArray(v) ? v : null);
const asName = (v: PdfVal | undefined): string | null => (v && typeof v === "object" && "n" in v ? v.n : null);
const asRef = (v: PdfVal | undefined): number | null => (v && typeof v === "object" && "r" in v ? v.r : null);
const asInt = (v: PdfVal | undefined): number | null => (typeof v === "number" && Number.isInteger(v) ? v : null);

function skipWs(src: string, pos: number): number {
  while (pos < src.length) {
    const ch = src.charCodeAt(pos);
    if (isWs(ch)) pos += 1;
    else if (ch === 0x25) while (pos < src.length && src.charCodeAt(pos) !== 0x0a && src.charCodeAt(pos++) !== 0x0d);
    else break;
  }
  return pos;
}

const decodeName = (raw: string) =>
  raw.includes("#")
    ? raw.replace(/#([0-9a-fA-F]{2})/g, (_m, h: string) => String.fromCharCode(Number.parseInt(h, 16)))
    : raw;

function readLit(src: string, start: number): { bytes: Buffer; next: number } {
  let [pos, depth] = [start + 1, 1];
  const out: number[] = [];
  while (pos < src.length && depth > 0) {
    const ch = src.charCodeAt(pos++);
    if (ch === 0x5c && pos < src.length) {
      const esc = src.charCodeAt(pos++);
      if (ESC[esc] !== undefined) out.push(ESC[esc]!);
      else if (esc === 0x0d) {
        if (src.charCodeAt(pos) === 0x0a) pos += 1;
      } else if (esc >= 0x30 && esc <= 0x37) {
        let oct = esc - 0x30;
        for (let k = 0; k < 2 && pos < src.length && src.charCodeAt(pos) >= 0x30 && src.charCodeAt(pos) <= 0x37; k++)
          oct = oct * 8 + (src.charCodeAt(pos++) - 0x30);
        out.push(oct & 0xff);
      } else if (esc !== 0x0a) out.push(esc);
    } else if (ch === 0x28) {
      depth += 1;
      out.push(ch);
    } else if (ch === 0x29) {
      if (--depth > 0) out.push(ch);
    } else out.push(ch & 0xff);
  }
  return { bytes: Buffer.from(out), next: pos };
}

function readWord(src: string, start: number) {
  let pos = start;
  while (pos < src.length && !isWs(src.charCodeAt(pos)) && !DELIMS.has(src.charCodeAt(pos))) pos += 1;
  return { word: src.slice(start, pos), next: pos };
}

function parseVal(src: string, start: number, depth = 0): { value: PdfVal; next: number; opWord?: string } {
  if (depth > 24) return { value: null, next: start };
  let pos = skipWs(src, start);
  if (pos >= src.length) return { value: null, next: pos };
  const ch = src.charCodeAt(pos);

  if (ch === 0x3c && src.charCodeAt(pos + 1) === 0x3c) {
    pos += 2;
    const dict: PdfDict = new Map();
    for (let g = 0; pos < src.length && g < 500; g++) {
      pos = skipWs(src, pos);
      if (pos >= src.length || (src.charCodeAt(pos) === 0x3e && src.charCodeAt(pos + 1) === 0x3e && (pos += 2))) break;
      if (src.charCodeAt(pos) !== 0x2f) {
        const t = readWord(src, pos);
        pos = t.next > pos ? t.next : pos + 1;
        continue;
      }
      const key = readWord(src, pos + 1);
      const val = parseVal(src, key.next, depth + 1);
      dict.set(decodeName(key.word), val.value);
      pos = val.next;
    }
    return { value: dict, next: pos };
  }
  if (ch === 0x3c) {
    const end = src.indexOf(">", pos + 1);
    return end === -1
      ? { value: { h: "" }, next: src.length }
      : { value: { h: src.slice(pos + 1, end).replace(/[^0-9a-fA-F]/g, "") }, next: end + 1 };
  }
  if (ch === 0x5b) {
    pos += 1;
    const items: PdfVal[] = [];
    for (let g = 0; pos < src.length && g < 4_000; g++) {
      pos = skipWs(src, pos);
      if (pos >= src.length || (src.charCodeAt(pos) === 0x5d && (pos += 1))) break;
      const prev = pos;
      const item = parseVal(src, pos, depth + 1);
      items.push(item.value);
      pos = item.next > prev ? item.next : prev + 1;
    }
    return { value: items, next: pos };
  }
  if (ch === 0x28)
    return (() => {
      const s = readLit(src, pos);
      return { value: s.bytes, next: s.next };
    })();
  if (ch === 0x2f)
    return (() => {
      const t = readWord(src, pos + 1);
      return { value: { n: decodeName(t.word) }, next: t.next };
    })();
  const t = readWord(src, pos);
  if (t.next === pos) return { value: null, next: pos + 1 };
  const w = t.word;
  if (w === "true" || w === "false" || w === "null") return { value: w === "null" ? null : w === "true", next: t.next };
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(w)) {
    const num = Number(w);
    if (Number.isInteger(num) && num >= 0) {
      const t2 = readWord(src, skipWs(src, t.next));
      const t3 = /^\d+$/.test(t2.word) ? readWord(src, skipWs(src, t2.next)) : null;
      if (t3?.word === "R") return { value: { r: num }, next: t3.next };
    }
    return { value: Number.isFinite(num) ? num : 0, next: t.next };
  }
  return { value: null, next: t.next, opWord: w };
}

function deref(ctx: Ctx, val: PdfVal | undefined): PdfVal | undefined {
  let cur = val;
  for (let i = 0; i < 6 && cur !== undefined; i++) {
    const r = asRef(cur);
    if (r === null) return cur;
    cur = ctx.objs.get(r)?.value;
  }
  return undefined;
}
const getDict = (ctx: Ctx, val: PdfVal | undefined) => asDict(deref(ctx, val));
const derefObj = (ctx: Ctx, val: PdfVal | undefined) => {
  const r = asRef(val);
  return r !== null ? (ctx.objs.get(r) ?? null) : null;
};

function scanObjects(ctx: Ctx): boolean {
  const src = ctx.latin1;
  const objRe = /\b(\d+)\s+\d+\s+obj\b/g;
  let pos = 0;
  while (pos < src.length && ctx.objs.size < MAX_OBJECTS && !timedOut(ctx)) {
    objRe.lastIndex = pos;
    const m = objRe.exec(src);
    const trIdx = src.indexOf("trailer", pos);
    if (trIdx !== -1 && (!m || trIdx < m.index)) {
      const after = skipWs(src, trIdx + 7);
      if (src.charCodeAt(after) === 0x3c && src.charCodeAt(after + 1) === 0x3c) {
        const parsed = parseVal(src, after);
        const dict = asDict(parsed.value);
        if (dict) {
          if (dict.has("Encrypt") && dict.get("Encrypt") !== null) return false;
          ctx.trailers.push(dict);
        }
        pos = Math.max(parsed.next, trIdx + 7);
      } else pos = trIdx + 7;
      continue;
    }
    if (!m) break;
    const num = Number.parseInt(m[1]!, 10);
    const parsed = parseVal(src, m.index + m[0].length);
    const bodyPos = skipWs(src, parsed.next);
    const dict = asDict(parsed.value);
    let [sStart, sEnd] = [-1, -1];
    if (src.startsWith("stream", bodyPos)) {
      let start = bodyPos + 6;
      if (src.charCodeAt(start) === 0x0d && src.charCodeAt(start + 1) === 0x0a) start += 2;
      else if (src.charCodeAt(start) === 0x0a || src.charCodeAt(start) === 0x0d) start += 1;
      const declLen = dict ? asInt(dict.get("Length")) : null;
      const probe =
        declLen !== null && declLen >= 0 && start + declLen <= src.length ? skipWs(src, start + declLen) : -1;
      if (probe !== -1 && src.startsWith("endstream", probe)) {
        [sStart, sEnd, pos] = [start, start + declLen!, probe + 9];
      } else {
        const idx = src.indexOf("endstream", start);
        let end = idx !== -1 ? idx : src.length;
        if (idx !== -1) {
          if (end > start && src.charCodeAt(end - 1) === 0x0a) end -= 1;
          if (end > start && src.charCodeAt(end - 1) === 0x0d) end -= 1;
        }
        [sStart, sEnd, pos] = [start, end, idx !== -1 ? idx + 9 : src.length];
      }
    } else pos = bodyPos;

    const endObjIdx = src.indexOf("endobj", pos);
    if (endObjIdx !== -1 && endObjIdx - pos < 4096) pos = endObjIdx + 6;
    if (dict && asName(dict.get("Type")) === "XRef") {
      if (dict.has("Encrypt") && dict.get("Encrypt") !== null) return false;
      ctx.trailers.push(dict);
    }
    if (dict && asName(dict.get("Filter")) === "Standard" && dict.has("O") && dict.has("U")) return false;
    ctx.objs.set(num, { num, value: parsed.value, sStart, sEnd });
  }
  return true;
}

function paeth(a: number, b: number, c: number): number {
  const [pa, pb, pc] = [Math.abs(b - c), Math.abs(a - c), Math.abs(a + b - 2 * c)];
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

function unfilterPng(data: Buffer, cols: number, colors: number, bpc: number): Buffer | null {
  if (cols <= 0 || colors <= 0 || bpc <= 0) return data;
  const [bpp, rowLen] = [Math.max(1, Math.ceil((colors * bpc) / 8)), Math.ceil((cols * colors * bpc) / 8)];
  const stride = rowLen + 1;
  if (rowLen <= 0 || data.length < stride) return data;
  const rows = Math.floor(data.length / stride);
  const out = Buffer.allocUnsafe(rows * rowLen);
  let prev: Buffer | null = null;
  for (let r = 0; r < rows; r++) {
    const [srcOff, dstOff, ft] = [r * stride, r * rowLen, data[r * stride] ?? 0];
    if (ft > 4) return null;
    for (let i = 0; i < rowLen; i++) {
      const [raw, a, b, c] = [
        data[srcOff + 1 + i] ?? 0,
        i >= bpp ? (out[dstOff + i - bpp] ?? 0) : 0,
        prev ? (prev[i] ?? 0) : 0,
        prev && i >= bpp ? (prev[i - bpp] ?? 0) : 0,
      ];
      const pred = ft === 1 ? a : ft === 2 ? b : ft === 3 ? (a + b) >> 1 : ft === 4 ? paeth(a, b, c) : 0;
      out[dstOff + i] = (raw + pred) & 0xff;
    }
    prev = out.subarray(dstOff, dstOff + rowLen);
  }
  return out;
}

function decodeStream(ctx: Ctx, obj: PdfObj): Buffer | null {
  if (obj.sStart < 0 || obj.sEnd < obj.sStart || timedOut(ctx)) return null;
  const raw = ctx.buf.subarray(obj.sStart, obj.sEnd);
  const dict = asDict(obj.value);
  const fv = dict ? deref(ctx, dict.get("Filter")) : undefined;
  const filters = asName(fv)
    ? [asName(fv)!]
    : (asArr(fv) ?? []).map((x) => asName(deref(ctx, x))).filter((n): n is string => Boolean(n));

  let data: Buffer | null = null;
  if (!filters.length) {
    if (raw.byteLength > MAX_STREAM_BYTES || ctx.totalBytes + raw.byteLength > MAX_TOTAL_BYTES) return null;
    ctx.totalBytes += raw.byteLength;
    data = raw;
  } else if (filters.length === 1 && (filters[0] === "FlateDecode" || filters[0] === "Fl")) {
    const rem = MAX_TOTAL_BYTES - ctx.totalBytes;
    if (rem <= 0) return null;
    const maxOutputLength = Math.min(MAX_STREAM_BYTES, rem);
    outer: for (const fn of [inflateSync, inflateRawSync]) {
      for (const opts of [{ maxOutputLength }, { maxOutputLength, finishFlush: zlibConstants.Z_SYNC_FLUSH }]) {
        try {
          data = fn(raw, opts);
          break outer;
        } catch {
          // Try next inflate variant.
        }
      }
    }
    if (!data) return null;
    ctx.totalBytes += data.byteLength;
  } else return null;

  if (dict) {
    let pv = deref(ctx, dict.get("DecodeParms"));
    const pa = asArr(pv);
    if (pa?.length) pv = deref(ctx, pa[0]);
    const parms = asDict(pv);
    const pi = (k: string, d: number) => (parms ? (asInt(deref(ctx, parms.get(k))) ?? d) : d);
    if (parms && pi("Predictor", 1) >= 10)
      data = unfilterPng(data, pi("Columns", 1), pi("Colors", 1), pi("BitsPerComponent", 8));
  }
  return data;
}

function expandObjStms(ctx: Ctx): void {
  for (const stm of [...ctx.objs.values()]) {
    if (ctx.objs.size >= MAX_OBJECTS || timedOut(ctx)) break;
    const dict = asDict(stm.value);
    if (!dict || asName(dict.get("Type")) !== "ObjStm") continue;
    const [count, first] = [asInt(deref(ctx, dict.get("N"))), asInt(deref(ctx, dict.get("First")))];
    const decoded = count && count > 0 && first !== null && first >= 0 ? decodeStream(ctx, stm) : null;
    if (!decoded || first! > decoded.length) continue;
    const nums = decoded.subarray(0, first!).toString("latin1").trim().split(/\s+/);
    const entries: Array<{ objNum: number; offset: number }> = [];
    for (let i = 0; i + 1 < nums.length && entries.length < count!; i += 2) {
      const [objNum, offset] = [Number.parseInt(nums[i]!, 10), Number.parseInt(nums[i + 1]!, 10)];
      if (Number.isInteger(objNum) && Number.isInteger(offset) && offset >= 0) entries.push({ objNum, offset });
    }
    const body = decoded.subarray(first!).toString("latin1");
    for (let i = 0; i < entries.length && ctx.objs.size < MAX_OBJECTS; i++) {
      const cur = entries[i]!;
      if (ctx.objs.has(cur.objNum)) continue;
      const nextOff = i + 1 < entries.length ? entries[i + 1]!.offset : body.length;
      if (cur.offset <= body.length && nextOff >= cur.offset)
        ctx.objs.set(cur.objNum, {
          num: cur.objNum,
          value: parseVal(body.slice(cur.offset, nextOff), 0).value,
          sStart: -1,
          sEnd: -1,
        });
    }
  }
}

function decodeUtf16BeHex(hex: string): string {
  const clean = hex.length % 2 === 0 ? hex : `${hex}0`;
  if (!clean.length) return "";
  if (clean.length === 2) return String.fromCharCode(Number.parseInt(clean, 16));
  let out = "";
  for (let i = 0; i + 3 < clean.length; i += 4) out += String.fromCharCode(Number.parseInt(clean.slice(i, i + 4), 16));
  return out;
}

function parseToUnicodeCMap(ctx: Ctx, raw: Buffer): CMap {
  const text = raw.toString("latin1");
  const [one, two] = [new Map<number, string>(), new Map<number, string>()];
  let local = 0;
  const canAdd = () => local < MAX_CMAP && ctx.cmapCount < MAX_CMAP && !timedOut(ctx);
  const add = (srcHex: string, dst: string) => {
    const code = Number.parseInt(srcHex, 16);
    if (!canAdd() || !Number.isFinite(code)) return;
    const t = srcHex.length <= 2 ? one : two;
    if (!t.has(code)) {
      local += 1;
      ctx.cmapCount += 1;
    }
    t.set(code, dst);
  };
  for (const m of text.matchAll(/beginbfchar\b([\s\S]*?)endbfchar/g))
    for (const p of m[1]!.matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g))
      if (canAdd()) add(p[1]!, decodeUtf16BeHex(p[2]!));
  for (const m of text.matchAll(/beginbfrange\b([\s\S]*?)endbfrange/g)) {
    for (const r of m[1]!.matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(?:<([0-9a-fA-F]+)>|\[([^\]]*)\])/g)) {
      if (!canAdd()) break;
      const [sHex, eHex] = [r[1]!, r[2]!];
      const [sCode, eCode] = [Number.parseInt(sHex, 16), Number.parseInt(eHex, 16)];
      if (!Number.isFinite(sCode) || !Number.isFinite(eCode) || eCode < sCode) continue;
      const span = Math.min(eCode - sCode + 1, MAX_BFRANGE);
      const arr = r[4] !== undefined ? [...r[4].matchAll(/<([0-9a-fA-F]+)>/g)].map((x) => x[1]!) : null;
      for (let i = 0; i < (arr ? Math.min(span, arr.length) : span) && canAdd(); i++) {
        const srcHex = (sCode + i).toString(16).padStart(sHex.length, "0");
        const dstHex =
          arr?.[i] ??
          (r[3]!.length > 4 ? r[3]!.slice(0, -4) : "") +
            ((Number.parseInt(r[3]!.slice(-4), 16) + i) & 0xffff).toString(16).padStart(Math.min(4, r[3]!.length), "0");
        add(srcHex, decodeUtf16BeHex(dstHex));
      }
    }
  }
  return { one, two };
}

function decodeWinAnsi(bytes: Buffer): string {
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    let out = "";
    for (let i = 2; i + 1 < bytes.length; i += 2) out += String.fromCharCode((bytes[i]! << 8) | bytes[i + 1]!);
    return out;
  }
  let out = "";
  for (const b of bytes) {
    if (b >= 0x80 && b <= 0x9f) {
      const ch = WIN_ANSI_HIGH[b - 0x80];
      if (ch && ch !== "\0") out += ch;
    } else if (b >= 0x20 || b === 0x0a || b === 0x0d || b === 0x09) out += String.fromCharCode(b);
  }
  return out;
}

function decodeCMap(bytes: Buffer, cmap: CMap | null | undefined): string {
  if (!bytes.length) return "";
  if ((bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) || !cmap || (!cmap.one.size && !cmap.two.size))
    return decodeWinAnsi(bytes);
  if (cmap.two.size > 0 && (cmap.one.size === 0 || bytes.length % 2 === 0) && bytes.length >= 2) {
    let [out, i, matched] = ["", 0, false];
    while (i + 1 < bytes.length) {
      const m2 = cmap.two.get((bytes[i]! << 8) | bytes[i + 1]!);
      if (m2 !== undefined) {
        out += m2;
        matched = true;
        i += 2;
      } else if (cmap.one.has(bytes[i]!)) {
        out += cmap.one.get(bytes[i]!)!;
        matched = true;
        i += 1;
      } else if (cmap.one.size === 0) {
        if (bytes[i] === 0 && bytes[i + 1]! >= 0x20 && bytes[i + 1]! <= 0x7e) out += String.fromCharCode(bytes[i + 1]!);
        i += 2;
      } else out += decodeWinAnsi(bytes.subarray(i, ++i));
    }
    if (i < bytes.length) out += cmap.one.get(bytes[i]!) ?? decodeWinAnsi(bytes.subarray(i));
    if (matched || cmap.one.size === 0) return out;
  }
  let out = "";
  for (let i = 0; i < bytes.length; i++) out += cmap.one.get(bytes[i]!) ?? decodeWinAnsi(bytes.subarray(i, i + 1));
  return out;
}

function mergeRes(ctx: Ctx, parent: PdfDict | null, child: PdfDict | null): PdfDict | null {
  if (!parent || !child) return parent ?? child;
  const merged = new Map(parent);
  for (const [k, v] of child) {
    const [p, n] = k === "Font" || k === "XObject" ? [getDict(ctx, merged.get(k)), getDict(ctx, v)] : [null, null];
    merged.set(k, p && n ? new Map([...p, ...n]) : v);
  }
  return merged;
}

function resolveFonts(ctx: Ctx, res: PdfDict | null): Map<string, CMap | null> {
  const fonts = new Map<string, CMap | null>();
  for (const [name, refOrDict] of (res ? getDict(ctx, res.get("Font")) : null) ?? []) {
    if (timedOut(ctx)) break;
    const toUni = getDict(ctx, refOrDict)?.get("ToUnicode");
    if (!toUni) continue;
    const ref = asRef(toUni);
    const key = ref !== null ? `ref:${ref}` : "";
    if (key && ctx.cmaps.has(key)) {
      fonts.set(name, ctx.cmaps.get(key) ?? null);
      continue;
    }
    const obj = derefObj(ctx, toUni);
    const decoded = obj ? decodeStream(ctx, obj) : null;
    const cmap = decoded ? parseToUnicodeCMap(ctx, decoded) : null;
    if (key) ctx.cmaps.set(key, cmap);
    if (obj) fonts.set(name, cmap);
  }
  return fonts;
}

function collectPages(ctx: Ctx): Array<{ dict: PdfDict; res: PdfDict | null }> {
  const pages: Array<{ dict: PdfDict; res: PdfDict | null }> = [];
  const visited = new Set<number>();
  let rootRef = ctx.trailers.map((t) => asRef(t.get("Root"))).find((r): r is number => r !== null) ?? null;
  if (rootRef === null)
    rootRef = [...ctx.objs.values()].find((o) => asName(asDict(o.value)?.get("Type")) === "Catalog")?.num ?? null;
  const walk = (node: PdfVal | undefined, inh: PdfDict | null) => {
    if (pages.length >= MAX_PAGES || timedOut(ctx)) return;
    const n = asRef(node);
    if (n !== null && (visited.has(n) || !visited.add(n))) return;
    const d = getDict(ctx, node);
    if (!d) return;
    const res = mergeRes(ctx, inh, getDict(ctx, d.get("Resources")));
    if (asName(d.get("Type")) === "Page" || (!d.has("Kids") && d.has("Contents")))
      return void pages.push({ dict: d, res });
    for (const kid of asArr(deref(ctx, d.get("Kids"))) ?? []) walk(kid, res);
  };
  if (rootRef !== null) walk(getDict(ctx, { r: rootRef })?.get("Pages"), null);
  if (!pages.length) {
    for (const o of ctx.objs.values()) {
      if (pages.length >= MAX_PAGES || timedOut(ctx)) break;
      const d = asDict(o.value);
      if (d && asName(d.get("Type")) === "Page") pages.push({ dict: d, res: getDict(ctx, d.get("Resources")) });
    }
  }
  return pages;
}

const pdfBytesOf = (v: PdfVal | undefined): Buffer | null =>
  Buffer.isBuffer(v)
    ? v
    : v && typeof v === "object" && "h" in v
      ? Buffer.from(v.h.length % 2 ? `${v.h}0` : v.h, "hex")
      : null;

const appendSep = (out: string[], sep: " " | "\n") => {
  const last = out.at(-1) ?? "";
  if (last && !(sep === " " ? /\s$/.test(last) : last.endsWith("\n"))) out.push(sep);
};

function walkContent(
  ctx: Ctx,
  bytes: Buffer,
  res: PdfDict | null,
  fonts: Map<string, CMap | null>,
  out: string[],
  outLen: { n: number },
  maxChars: number,
  depth = 0,
): void {
  if (timedOut(ctx) || outLen.n >= maxChars * 2) return;
  const src = bytes.toString("latin1");
  let [args, pos, activeFont] = [[] as PdfVal[], 0, undefined as CMap | null | undefined];
  let [leading, lineX, lineY, hasPos] = [0, 0, 0, false];

  const emit = (v: PdfVal | undefined) => {
    const b = pdfBytesOf(v);
    const txt = b ? decodeCMap(b, activeFont) : "";
    if (txt) {
      out.push(txt);
      outLen.n += txt.length;
    }
  };

  while (pos < src.length && !timedOut(ctx) && outLen.n < maxChars * 2) {
    const prev = pos;
    const tok = parseVal(src, pos);
    pos = tok.next > prev ? tok.next : prev + 1;
    if (!tok.opWord) {
      if (tok.next > prev) args.push(tok.value);
      continue;
    }
    const op = tok.opWord;
    if (op === "BT") [lineX, lineY, hasPos] = [0, 0, false];
    else if (op === "ET") [hasPos] = [false, appendSep(out, "\n")];
    else if (op === "Tf") activeFont = asName(args[0]) ? fonts.get(asName(args[0])!) : undefined;
    else if (op === "TL") leading = typeof args[0] === "number" ? args[0] : 0;
    else if (op === "Td" || op === "TD" || op === "Tm") {
      const [i0, isTm] = [op === "Tm" ? 4 : 0, op === "Tm"];
      const [dx, dy] = [args[i0], args[i0 + 1]].map((v) => (typeof v === "number" ? v : 0)) as [number, number];
      if (op === "TD") leading = -dy;
      const [mx, my] = [isTm ? dx - lineX : dx, isTm ? dy - lineY : dy];
      [lineX, lineY] = [isTm ? dx : lineX + dx, isTm ? dy : lineY + dy];
      if (hasPos) {
        if (Math.abs(my) > 1.5) appendSep(out, "\n");
        else if (mx > (isTm ? 1 : 0.5)) appendSep(out, " ");
      }
      hasPos = true;
    } else if (op === "T*" || op === "'" || op === '"') {
      if (op === "T*") lineY -= leading;
      appendSep(out, "\n");
      if (op !== "T*") emit(args[op === "'" ? 0 : 2]);
    } else if (op === "Tj") emit(args[0]);
    else if (op === "TJ") {
      for (const item of asArr(args[0]) ?? []) {
        if (typeof item === "number") {
          if (item < -120) appendSep(out, " ");
        } else emit(item);
      }
    } else if (op === "Do" && depth < 1 && res) {
      const xName = asName(args[0]);
      const xObj = xName ? derefObj(ctx, getDict(ctx, res.get("XObject"))?.get(xName)) : null;
      const xDict = xObj ? asDict(xObj.value) : null;
      const fb = xObj && xDict && asName(xDict.get("Subtype")) === "Form" ? decodeStream(ctx, xObj) : null;
      if (fb?.length) {
        const fRes = mergeRes(ctx, res, getDict(ctx, xDict!.get("Resources")));
        walkContent(ctx, fb, fRes, resolveFonts(ctx, fRes), out, outLen, maxChars, depth + 1);
      }
    }
    args = [];
  }
}

/** Pure-TypeScript + `node:zlib` in-memory PDF text extractor (GMAIL-7). */
export function extractPdfText(pdfBytes: Buffer, options: { maxChars?: number; deadlineMs?: number } = {}): string {
  try {
    if (!Buffer.isBuffer(pdfBytes) || !pdfBytes.byteLength || pdfBytes.byteLength > MAX_PDF_EXTRACT_BYTES) return "";
    if (pdfBytes.subarray(0, 1024).indexOf("%PDF-") === -1) return "";
    const maxChars = Math.max(1, Math.min(20_000, options.maxChars ?? MAX_PDF_TEXT_CHARS));
    const ctx: Ctx = {
      buf: pdfBytes,
      latin1: pdfBytes.toString("latin1"),
      objs: new Map(),
      trailers: [],
      totalBytes: 0,
      cmapCount: 0,
      deadline: Date.now() + Math.max(10, options.deadlineMs ?? 500),
      cmaps: new Map(),
    };
    if (!scanObjects(ctx)) return "";
    expandObjStms(ctx);
    if (ctx.trailers.some((tr) => tr.has("Encrypt") && tr.get("Encrypt") !== null)) return "";

    const [out, outLen] = [[] as string[], { n: 0 }];
    for (const page of collectPages(ctx)) {
      if (timedOut(ctx) || outLen.n >= maxChars * 2) break;
      const cv = page.dict.get("Contents");
      if (!cv) continue;
      const refs = asArr(deref(ctx, cv)) ?? [cv];
      const chunks = refs
        .map((x) => derefObj(ctx, x))
        .filter((o): o is PdfObj => Boolean(o && o.sStart >= 0 && !timedOut(ctx)))
        .map((s) => decodeStream(ctx, s))
        .filter((b): b is Buffer => Boolean(b?.length));
      if (!chunks.length) continue;
      const buf = chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks.flatMap((c) => [c, Buffer.from("\n")]));
      walkContent(ctx, buf, page.res, resolveFonts(ctx, page.res), out, outLen, maxChars, 0);
      appendSep(out, "\n");
    }
    const text = out
      .join("")
      .replace(/\r\n?/g, "\n")
      .replace(/\u00a0/g, " ");
    const norm = text
      .split("\n")
      .map((l) => l.replace(/[ \t\f\v]+/g, " ").trim())
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    return norm.length <= maxChars ? norm : norm.slice(0, maxChars).trimEnd();
  } catch {
    return "";
  }
}

import "server-only";
import { isCurrencyCode } from "@/shared/currencies";
import { isPositiveRate, trimAmount } from "@/shared/money";

const MAX_FX_CACHE = 500;
const MAX_FX_BODY_BYTES = 262_144;
const FX_CACHE_TTL_MS = 60 * 60 * 1000;
const UPSTREAM_TIMEOUT_MS = 5000;
const PUBLIC_FX_MIN_INTERVAL_MS = 1000;
const FRANKFURTER_BASE_URL = "https://api.frankfurter.dev/v1/latest";
const OPEN_ER_API_BASE_URL = "https://open.er-api.com/v6/latest";

type CacheEntry = {
  rate: string;
  expiresAt: number;
};

const globalForFx = globalThis as unknown as {
  __fnFxCache?: Map<string, CacheEntry>;
  __fnPublicFxGate?: Promise<void>;
  __fnPublicFxLastReqMs?: number;
};

function fxCache(): Map<string, CacheEntry> {
  return (globalForFx.__fnFxCache ??= new Map());
}

/** Clears the in-memory FX cache and public upstream rate gate; for tests. */
export function clearFxCacheForTests(): void {
  fxCache().clear();
  globalForFx.__fnPublicFxGate = undefined;
  globalForFx.__fnPublicFxLastReqMs = undefined;
}

/** Enforces `>= 1000 ms` spacing between public FX upstream requests when `FX_RATES_URL` is unset. */
async function waitForPublicFxSlot(): Promise<void> {
  const prev = globalForFx.__fnPublicFxGate ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  globalForFx.__fnPublicFxGate = prev.then(() => gate);
  await prev;
  try {
    const now = Date.now();
    const last = globalForFx.__fnPublicFxLastReqMs;
    if (last !== undefined) {
      const waitMs = PUBLIC_FX_MIN_INTERVAL_MS - (now - last);
      if (waitMs > 0) {
        await new Promise<void>((r) => setTimeout(r, waitMs));
      }
    }
    globalForFx.__fnPublicFxLastReqMs = Date.now();
  } finally {
    release();
  }
}

function getCachedRate(key: string, now = Date.now()): string | null {
  const cache = fxCache();
  const entry = cache.get(key);
  if (!entry) return null;
  if (now >= entry.expiresAt) {
    cache.delete(key);
    return null;
  }
  cache.delete(key);
  cache.set(key, entry);
  return entry.rate;
}

function setCachedRate(key: string, rate: string, now = Date.now()): void {
  const cache = fxCache();
  if (cache.has(key)) cache.delete(key);
  while (cache.size >= MAX_FX_CACHE) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
  cache.set(key, { rate, expiresAt: now + FX_CACHE_TTL_MS });
}

type FxUpstream = { kind: "public" } | { kind: "custom"; baseUrl: string } | { kind: "disabled" };

function resolveFxUpstream(): FxUpstream {
  const raw = process.env.FX_RATES_URL?.trim();
  if (!raw) return { kind: "public" };
  if (raw.toLowerCase() === "off") return { kind: "disabled" };
  try {
    const parsed = new URL(raw);
    if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || parsed.username || parsed.password) {
      return { kind: "disabled" };
    }
    return { kind: "custom", baseUrl: raw.replace(/\/+$/, "") };
  } catch {
    return { kind: "disabled" };
  }
}

function numberToDecimalString(n: number): string | null {
  if (!Number.isFinite(n) || n <= 0) return null;
  const raw = n.toString();
  if (!/[eE]/.test(raw)) return raw;
  const [mantissa, expStr] = raw.toLowerCase().split("e");
  if (!mantissa || !expStr) return null;
  const exp = Number.parseInt(expStr, 10);
  if (!Number.isFinite(exp)) return null;
  const [intPart = "", fracPart = ""] = mantissa.split(".");
  const digits = `${intPart}${fracPart}`;
  const newDotPos = intPart.length + exp;
  if (newDotPos <= 0) {
    return `0.${"0".repeat(-newDotPos)}${digits}`;
  }
  if (newDotPos >= digits.length) {
    return `${digits}${"0".repeat(newDotPos - digits.length)}`;
  }
  return `${digits.slice(0, newDotPos)}.${digits.slice(newDotPos)}`;
}

/**
 * Inverts a positive `1 toCurrency = X fromCurrency` quote into `1 fromCurrency = rate toCurrency`
 * using scaled `BigInt` division (`10^(10 + fracLen) / scaledX`) rounded half-up to 10 decimal places.
 */
export function invertRateTo10Decimals(value: unknown): string | null {
  if (typeof value !== "number") return null;
  const dec = numberToDecimalString(value);
  if (!dec) return null;
  const dot = dec.indexOf(".");
  const intPart = dot === -1 ? dec : dec.slice(0, dot);
  const fracPart = dot === -1 ? "" : dec.slice(dot + 1);
  if (!/^\d+$/.test(intPart) || (fracPart && !/^\d+$/.test(fracPart))) return null;

  const denominator = BigInt(`${intPart}${fracPart}`);
  if (denominator <= 0n) return null;

  const numerator = 10n ** BigInt(10 + fracPart.length);
  let quotient = numerator / denominator;
  const remainder = numerator % denominator;
  if (remainder * 2n >= denominator) {
    quotient += 1n;
  }

  const padded = quotient.toString().padStart(11, "0");
  const outInt = padded.slice(0, padded.length - 10);
  const outFrac = padded.slice(padded.length - 10);
  const normalized = trimAmount(`${outInt}.${outFrac}`);
  return isPositiveRate(normalized) ? normalized : null;
}

async function readBoundedText(res: Response, maxBytes = MAX_FX_BODY_BYTES): Promise<string | null> {
  if (!res.body) {
    const text = await res.text();
    return Buffer.byteLength(text, "utf8") <= maxBytes ? text : null;
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let totalBytes = 0;
  let text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    return text;
  } catch {
    return null;
  }
}

async function fetchRatesFromEndpoint(url: string, currencies: readonly string[]): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  let res: Response;
  try {
    res = await fetch(url, {
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      cache: "no-store",
      headers: { Accept: "application/json", "User-Agent": "FieldNotes/1.0" },
    });
  } catch {
    return found;
  }
  if (!res.ok) return found;

  const rawBody = await readBoundedText(res);
  if (rawBody === null) return found;

  let data: unknown;
  try {
    data = JSON.parse(rawBody);
  } catch {
    return found;
  }
  if (!data || typeof data !== "object") return found;
  const body = data as { result?: unknown; rates?: unknown };
  if (body.result === "error") return found;
  if (!body.rates || typeof body.rates !== "object" || Array.isArray(body.rates)) return found;

  const ratesObj = body.rates as Record<string, unknown>;
  for (const from of currencies) {
    const inverted = invertRateTo10Decimals(ratesObj[from]);
    if (inverted) {
      found.set(from, inverted);
    }
  }
  return found;
}

function buildRatesQueryUrl(baseUrl: string, toCurrency: string, currencies: readonly string[]): string {
  const url = new URL(baseUrl);
  url.searchParams.set("base", toCurrency);
  url.searchParams.set("symbols", currencies.join(","));
  return url.toString();
}

/**
 * Privacy-safe reference FX lookup (`1 fromCurrency = rate toCurrency`).
 * Sends ONLY validated 3-letter uppercase ISO 4217 currency codes; zero trip/user identifiers or amounts.
 */
export async function fetchReferenceRates(
  fromCurrencies: readonly string[],
  toCurrency: string,
): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  if (!isCurrencyCode(toCurrency)) return result;

  const requested = [...new Set(fromCurrencies.filter((c) => isCurrencyCode(c) && c !== toCurrency))].sort();
  if (requested.length === 0) return result;

  const missing: string[] = [];
  for (const from of requested) {
    const cached = getCachedRate(`${from}->${toCurrency}`);
    if (cached) {
      result.set(from, cached);
    } else {
      missing.push(from);
    }
  }
  if (missing.length === 0) return result;

  const upstream = resolveFxUpstream();
  if (upstream.kind === "disabled") return result;

  if (upstream.kind === "custom") {
    const url = buildRatesQueryUrl(upstream.baseUrl, toCurrency, missing);
    const customFound = await fetchRatesFromEndpoint(url, missing);
    for (const [from, rate] of customFound) {
      setCachedRate(`${from}->${toCurrency}`, rate);
      result.set(from, rate);
    }
    return result;
  }

  await waitForPublicFxSlot();
  const frankfurterUrl = buildRatesQueryUrl(FRANKFURTER_BASE_URL, toCurrency, missing);
  const primaryFound = await fetchRatesFromEndpoint(frankfurterUrl, missing);
  for (const [from, rate] of primaryFound) {
    setCachedRate(`${from}->${toCurrency}`, rate);
    result.set(from, rate);
  }

  const stillMissing = missing.filter((c) => !result.has(c));
  if (stillMissing.length > 0) {
    await waitForPublicFxSlot();
    const fallbackUrl = new URL(OPEN_ER_API_BASE_URL);
    fallbackUrl.pathname = `${fallbackUrl.pathname.replace(/\/+$/, "")}/${encodeURIComponent(toCurrency)}`;
    const fallbackFound = await fetchRatesFromEndpoint(fallbackUrl.toString(), stillMissing);
    for (const [from, rate] of fallbackFound) {
      setCachedRate(`${from}->${toCurrency}`, rate);
      result.set(from, rate);
    }
  }

  return result;
}

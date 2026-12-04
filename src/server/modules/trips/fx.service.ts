import "server-only";
import { createIntervalGate, resolveCustomUpstream, TtlLruCache } from "@/server/core/lru";
import { isCurrencyCode } from "@/shared/currencies";
import { isPositiveRate, trimAmount } from "@/shared/money";

const [MAX_FX_BODY_BYTES, FX_CACHE_TTL_MS, UPSTREAM_TIMEOUT_MS] = [262_144, 60 * 60 * 1000, 5000];
const FRANKFURTER_BASE_URL = "https://api.frankfurter.dev/v1/latest";
const OPEN_ER_API_BASE_URL = "https://open.er-api.com/v6/latest";

const fxCache = new TtlLruCache<string, string>({ maxSize: 500, globalKey: "__fnFxCache" });
const publicFxGate = createIntervalGate(1000, "__fnPublicFxGateState");

/** Clears the in-memory FX cache and public upstream rate gate; for tests. */
export function clearFxCacheForTests(): void {
  fxCache.clear();
  publicFxGate.reset();
}

function numberToDecimalString(n: number): string | null {
  if (!Number.isFinite(n) || n <= 0) return null;
  const raw = n.toString();
  if (!/[eE]/.test(raw)) return raw;
  const [mantissa, expStr] = raw.toLowerCase().split("e");
  const exp = mantissa && expStr ? Number.parseInt(expStr, 10) : Number.NaN;
  if (!Number.isFinite(exp)) return null;
  const [intPart = "", fracPart = ""] = mantissa!.split(".");
  const [digits, dotPos] = [`${intPart}${fracPart}`, intPart.length + exp];
  if (dotPos <= 0) return `0.${"0".repeat(-dotPos)}${digits}`;
  return dotPos >= digits.length
    ? `${digits}${"0".repeat(dotPos - digits.length)}`
    : `${digits.slice(0, dotPos)}.${digits.slice(dotPos)}`;
}

/** Inverts `1 toCurrency = X fromCurrency` into `1 fromCurrency = rate toCurrency` using half-up 10-decimal `BigInt` math. */
export function invertRateTo10Decimals(value: unknown): string | null {
  const dec = typeof value === "number" ? numberToDecimalString(value) : null;
  if (!dec) return null;
  const dot = dec.indexOf(".");
  const [intPart, fracPart] = [dot === -1 ? dec : dec.slice(0, dot), dot === -1 ? "" : dec.slice(dot + 1)];
  if (!/^\d+$/.test(intPart) || (fracPart && !/^\d+$/.test(fracPart))) return null;

  const denominator = BigInt(`${intPart}${fracPart}`);
  if (denominator <= 0n) return null;
  const numerator = 10n ** BigInt(10 + fracPart.length);
  let quotient = numerator / denominator;
  if ((numerator % denominator) * 2n >= denominator) quotient += 1n;

  const padded = quotient.toString().padStart(11, "0");
  const normalized = trimAmount(`${padded.slice(0, padded.length - 10)}.${padded.slice(padded.length - 10)}`);
  return isPositiveRate(normalized) ? normalized : null;
}

async function readBoundedText(res: Response, maxBytes = MAX_FX_BODY_BYTES): Promise<string | null> {
  if (!res.body) {
    const text = await res.text();
    return Buffer.byteLength(text, "utf8") <= maxBytes ? text : null;
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let [total, text] = [0, ""];
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      if ((total += value.byteLength) > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      text += decoder.decode(value, { stream: true });
    }
    return text + decoder.decode();
  } catch {
    return null;
  }
}

async function fetchRatesFromEndpoint(url: string, currencies: readonly string[]): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  try {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      cache: "no-store",
      headers: { Accept: "application/json", "User-Agent": "FieldNotes/1.0" },
    });
    const rawBody = res.ok ? await readBoundedText(res) : null;
    const data = rawBody !== null ? (JSON.parse(rawBody) as { result?: unknown; rates?: unknown } | null) : null;
    if (
      !data ||
      typeof data !== "object" ||
      data.result === "error" ||
      !data.rates ||
      typeof data.rates !== "object" ||
      Array.isArray(data.rates)
    )
      return found;
    const ratesObj = data.rates as Record<string, unknown>;
    for (const from of currencies) {
      const inverted = invertRateTo10Decimals(ratesObj[from]);
      if (inverted) found.set(from, inverted);
    }
  } catch {
    // Upstream failure or invalid JSON returns partial/empty map cleanly.
  }
  return found;
}

function buildRatesQueryUrl(baseUrl: string, toCurrency: string, currencies: readonly string[]): string {
  const url = new URL(baseUrl);
  url.searchParams.set("base", toCurrency);
  url.searchParams.set("symbols", currencies.join(","));
  return url.toString();
}

function cacheAndStore(toCurrency: string, found: Map<string, string>, result: Map<string, string>): void {
  for (const [from, rate] of found) {
    fxCache.set(`${from}->${toCurrency}`, rate, FX_CACHE_TTL_MS);
    result.set(from, rate);
  }
}

/** Privacy-safe reference FX lookup (`1 fromCurrency = rate toCurrency`); sends ONLY validated uppercase ISO 4217 codes. */
export async function fetchReferenceRates(
  fromCurrencies: readonly string[],
  toCurrency: string,
): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  if (!isCurrencyCode(toCurrency)) return result;

  const requested = [...new Set(fromCurrencies.filter((c) => isCurrencyCode(c) && c !== toCurrency))].sort();
  if (!requested.length) return result;

  const missing: string[] = [];
  for (const from of requested) {
    const cached = fxCache.get(`${from}->${toCurrency}`);
    if (cached) result.set(from, cached);
    else missing.push(from);
  }
  if (!missing.length) return result;

  const upstream = resolveCustomUpstream(process.env.FX_RATES_URL);
  if (upstream.kind === "disabled") return result;

  if (upstream.kind === "custom") {
    cacheAndStore(
      toCurrency,
      await fetchRatesFromEndpoint(buildRatesQueryUrl(upstream.baseUrl, toCurrency, missing), missing),
      result,
    );
    return result;
  }

  await publicFxGate.wait();
  cacheAndStore(
    toCurrency,
    await fetchRatesFromEndpoint(buildRatesQueryUrl(FRANKFURTER_BASE_URL, toCurrency, missing), missing),
    result,
  );

  const stillMissing = missing.filter((c) => !result.has(c));
  if (stillMissing.length) {
    await publicFxGate.wait();
    const fallback = new URL(OPEN_ER_API_BASE_URL);
    fallback.pathname = `${fallback.pathname.replace(/\/+$/, "")}/${encodeURIComponent(toCurrency)}`;
    cacheAndStore(toCurrency, await fetchRatesFromEndpoint(fallback.toString(), stillMissing), result);
  }
  return result;
}

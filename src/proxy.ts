import { NextResponse, type NextRequest } from "next/server";

/**
 * Security headers and a per-request CSP nonce. Not an authorization boundary:
 * every page and Route Handler checks the session and trip access itself.
 */
export function proxy(request: NextRequest) {
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const dev = process.env.NODE_ENV === "development";
  // Sign-in redirects to Google and, when set up, to Apple and WeChat. APPLE_ORIGIN and WECHAT_OPEN_ORIGIN point
  // tests at stand-in servers; an unusable override falls back to the provider's own host.
  const hostOf = (override: string | undefined, own: string) => {
    try {
      const url = new URL(override?.trim() || own);
      return url.protocol === "http:" || url.protocol === "https:" ? url.origin : own;
    } catch {
      return own;
    }
  };
  const signInHosts = [
    "https://accounts.google.com",
    hostOf(process.env.APPLE_ORIGIN, "https://appleid.apple.com"),
    hostOf(process.env.WECHAT_OPEN_ORIGIN, "https://open.weixin.qq.com"),
  ];
  const vectorTileOrigin = hostOf(
    process.env.VECTOR_TILE_URL?.trim() || process.env.NEXT_PUBLIC_VECTOR_TILE_URL,
    "https://tiles.openfreemap.org",
  );
  const vectorGlyphsOrigin = hostOf(
    process.env.VECTOR_GLYPHS_URL?.trim() || process.env.NEXT_PUBLIC_VECTOR_GLYPHS_URL,
    "https://tiles.openfreemap.org",
  );
  const vectorOrigins = [...new Set([vectorTileOrigin, vectorGlyphsOrigin])];
  const csp = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    `style-src 'self' 'nonce-${nonce}'`,
    "style-src-attr 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    `connect-src 'self' ${vectorOrigins.join(" ")}`,
    "worker-src 'self' blob:",
    "child-src 'self' blob:",
    // The event side panel embeds Google's Maps Embed API (MAP-8); nothing else may be framed.
    "frame-src https://www.google.com",
    "object-src 'none'",
    "base-uri 'self'",
    `form-action 'self' ${signInHosts.join(" ")}`,
    "frame-ancestors 'none'",
    ...(dev ? [] : ["upgrade-insecure-requests"]),
  ].join("; ");
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  // Where a signed-out visitor returns after sign-in, query included (?view=bookings, ?filter=past).
  requestHeaders.set("x-return-path", request.nextUrl.pathname + request.nextUrl.search);
  requestHeaders.set("Content-Security-Policy", csp);
  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set("Content-Security-Policy", csp);
  response.headers.set("X-Content-Type-Options", "nosniff");
  response.headers.set("X-Frame-Options", "DENY");
  response.headers.set("Referrer-Policy", "no-referrer");
  response.headers.set("Cache-Control", "private, no-store");
  // Before anything is read, so a saved copy of this page is known to hold every change saved before then (TRIP-13).
  response.headers.set("x-server-time", String(Date.now()));
  if (!dev) response.headers.set("Strict-Transport-Security", "max-age=63072000; includeSubDomains");
  return response;
}

export const config = {
  // Public static/PWA assets hold no private trip data.
  matcher: [
    { source: "/((?!_next/static|_next/image|favicon.ico|icon.png|apple-icon.png|sw.js|manifest.webmanifest).*)" },
  ],
};

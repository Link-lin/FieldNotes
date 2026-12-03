import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { proxy } from "@/proxy";

afterEach(() => vi.unstubAllEnvs());

const csp = () => proxy(new NextRequest("http://localhost:3000/sign-in")).headers.get("content-security-policy")!;
const directive = (name: string) => new RegExp(`${name} ([^;]+)`).exec(csp())![1]!.split(" ");
const formAction = () => directive("form-action");

describe("the content security policy's form-action", () => {
  it("lets a sign-in form redirect to Google, Apple and WeChat at their own hosts, and nowhere else", () => {
    vi.stubEnv("APPLE_ORIGIN", "");
    vi.stubEnv("WECHAT_OPEN_ORIGIN", "");
    expect(formAction()).toEqual([
      "'self'",
      "https://accounts.google.com",
      "https://appleid.apple.com",
      "https://open.weixin.qq.com",
    ]);
  });

  it("follows the overrides that point a test at stand-in servers, down to the origin", () => {
    vi.stubEnv("APPLE_ORIGIN", "http://127.0.0.1:4020/auth/");
    vi.stubEnv("WECHAT_OPEN_ORIGIN", "http://127.0.0.1:4010");
    expect(formAction()).toEqual([
      "'self'",
      "https://accounts.google.com",
      "http://127.0.0.1:4020",
      "http://127.0.0.1:4010",
    ]);
  });

  it("falls back to the real hosts when an override isn't a usable address", () => {
    vi.stubEnv("APPLE_ORIGIN", "not a url");
    vi.stubEnv("WECHAT_OPEN_ORIGIN", "also not");
    expect(formAction()).toEqual([
      "'self'",
      "https://accounts.google.com",
      "https://appleid.apple.com",
      "https://open.weixin.qq.com",
    ]);
  });
});

describe("the content security policy for vector map tiles and workers", () => {
  it("allows OpenFreeMap by default and deduplicates identical tile and glyph origins", () => {
    vi.stubEnv("NEXT_PUBLIC_VECTOR_TILE_URL", "");
    vi.stubEnv("NEXT_PUBLIC_VECTOR_GLYPHS_URL", "");
    expect(directive("connect-src")).toEqual(["'self'", "https://tiles.openfreemap.org"]);
    expect(directive("worker-src")).toEqual(["'self'", "blob:"]);
    expect(directive("child-src")).toEqual(["'self'", "blob:"]);
  });

  it("adds custom http/https vector tile and glyph origins (including runtime VECTOR_*) and rejects non-http protocols", () => {
    vi.stubEnv("VECTOR_TILE_URL", "");
    vi.stubEnv("VECTOR_GLYPHS_URL", "");
    vi.stubEnv("NEXT_PUBLIC_VECTOR_TILE_URL", "https://tiles.example.com/planet");
    vi.stubEnv("NEXT_PUBLIC_VECTOR_GLYPHS_URL", "javascript:alert(1)");
    expect(directive("connect-src")).toEqual(["'self'", "https://tiles.example.com", "https://tiles.openfreemap.org"]);

    vi.stubEnv("VECTOR_TILE_URL", "https://runtime-tiles.example.org/planet");
    vi.stubEnv("VECTOR_GLYPHS_URL", "https://runtime-fonts.example.org/{fontstack}/{range}.pbf");
    expect(directive("connect-src")).toEqual([
      "'self'",
      "https://runtime-tiles.example.org",
      "https://runtime-fonts.example.org",
    ]);
  });
});

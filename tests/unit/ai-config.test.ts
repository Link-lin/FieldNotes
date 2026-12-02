import { afterEach, describe, expect, it, vi } from "vitest";
import { aiConfig } from "@/server/core/env";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("aiConfig (CHAT-7)", () => {
  it("returns null when AI_BASE_URL is unset or blank", () => {
    vi.stubEnv("AI_BASE_URL", "");
    expect(aiConfig()).toBeNull();
    vi.stubEnv("AI_BASE_URL", "   ");
    expect(aiConfig()).toBeNull();
  });

  it("uses gpt-5.4 and responses mode by default and strips trailing slashes", () => {
    vi.stubEnv("AI_BASE_URL", " http://127.0.0.1:8317/v1/// ");
    vi.stubEnv("AI_API_KEY", "");
    vi.stubEnv("AI_MODEL", "");
    vi.stubEnv("AI_API_MODE", "");
    expect(aiConfig()).toEqual({
      baseUrl: "http://127.0.0.1:8317/v1",
      apiKey: null,
      model: "gpt-5.4",
      mode: "responses",
    });
  });

  it("reads explicit API key, model, and chat mode", () => {
    vi.stubEnv("AI_BASE_URL", "https://proxy.example.com/v1");
    vi.stubEnv("AI_API_KEY", " secret-key ");
    vi.stubEnv("AI_MODEL", " gpt-5.4-mini ");
    vi.stubEnv("AI_API_MODE", "CHAT");
    expect(aiConfig()).toEqual({
      baseUrl: "https://proxy.example.com/v1",
      apiKey: "secret-key",
      model: "gpt-5.4-mini",
      mode: "chat",
    });
  });

  it("returns null and logs a safe error for malformed or non-http(s) AI_BASE_URL values", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("AI_BASE_URL", "not-a-url");
    expect(aiConfig()).toBeNull();

    vi.stubEnv("AI_BASE_URL", "ftp://proxy.example.com/v1");
    expect(aiConfig()).toBeNull();

    expect(spy).toHaveBeenCalledWith("[ai] invalid configuration");
    spy.mockRestore();
  });

  it("returns null and logs a safe error for invalid AI_API_MODE values", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("AI_BASE_URL", "http://127.0.0.1:8317/v1");
    vi.stubEnv("AI_API_MODE", "other");
    expect(aiConfig()).toBeNull();
    expect(spy).toHaveBeenCalledWith("[ai] invalid configuration");
    spy.mockRestore();
  });
});

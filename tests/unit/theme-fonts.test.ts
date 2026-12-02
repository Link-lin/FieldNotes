import { afterEach, describe, expect, it, vi } from "vitest";
import {
  areThemeFontsLoaded,
  loadThemeFonts,
  preloadThemeFonts,
  THEME_FONT_SPECS,
} from "@/components/layout/ThemeProvider/theme-fonts";

describe("theme font preloading and timeout race", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("loads every display and body face for the target theme and resolves loaded", async () => {
    const loaded: string[] = [];
    const fonts = {
      load: vi.fn(async (spec: string) => {
        loaded.push(spec);
        return [];
      }),
    };

    const result = await loadThemeFonts("paper", { fonts, timeoutMs: 400 });
    expect(result).toBe("loaded");
    expect(loaded).toEqual([...THEME_FONT_SPECS.paper]);
  });

  it("resolves timeout after 400 ms when font loading stalls", async () => {
    vi.useFakeTimers();
    const fonts = {
      load: vi.fn(() => new Promise<never>(() => {})),
    };

    const pending = loadThemeFonts("archipelago", { fonts, timeoutMs: 400 });
    await vi.advanceTimersByTimeAsync(400);
    await expect(pending).resolves.toBe("timeout");
    expect(fonts.load).toHaveBeenCalledTimes(THEME_FONT_SPECS.archipelago.length);
  });

  it("resolves cleanly even if a font load rejects", async () => {
    const fonts = {
      load: vi.fn(async () => {
        throw new Error("network error");
      }),
    };

    await expect(loadThemeFonts("instrument", { fonts, timeoutMs: 400 })).resolves.toBe("loaded");
  });

  it("preloadThemeFonts starts loads without surfacing rejections", () => {
    const fonts = {
      load: vi.fn(() => Promise.reject(new Error("offline"))),
    };

    expect(() => preloadThemeFonts("paper", fonts)).not.toThrow();
    expect(fonts.load).toHaveBeenCalledTimes(THEME_FONT_SPECS.paper.length);
  });

  it("areThemeFontsLoaded reports true only when every face checks loaded", () => {
    const partial = {
      load: vi.fn(async () => []),
      check: vi.fn((spec: string) => spec.includes("Source Serif 4")),
    };
    const ready = {
      load: vi.fn(async () => []),
      check: vi.fn(() => true),
    };

    expect(areThemeFontsLoaded("paper", partial)).toBe(false);
    expect(areThemeFontsLoaded("paper", ready)).toBe(true);
  });

  it("preloads only Archivo Variable for Instrument so Apple devices do not fetch unused Inter", () => {
    expect(THEME_FONT_SPECS.instrument).toEqual(['800 1em "Archivo Variable"']);
  });
});

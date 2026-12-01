import { describe, expect, it } from "vitest";
import { accountThemeSchema, toFieldErrors } from "@/shared/schemas";
import { DEFAULT_THEME, isTheme, parseTheme, THEMES } from "@/shared/theme";

describe("theme helpers (THEME-1)", () => {
  it("lists the three supported themes with Instrument as default", () => {
    expect(THEMES).toEqual(["paper", "instrument", "archipelago"]);
    expect(DEFAULT_THEME).toBe("instrument");
  });

  it("identifies valid themes and rejects anything else", () => {
    for (const t of THEMES) expect(isTheme(t)).toBe(true);
    for (const bad of ["", "Paper", "INSTRUMENT", "dark", "light", null, undefined, 123, {}]) {
      expect(isTheme(bad)).toBe(false);
    }
  });

  it("falls back to Instrument for missing or unknown values", () => {
    expect(parseTheme("paper")).toBe("paper");
    expect(parseTheme("instrument")).toBe("instrument");
    expect(parseTheme("archipelago")).toBe("archipelago");
    expect(parseTheme(null)).toBe("instrument");
    expect(parseTheme(undefined)).toBe("instrument");
    expect(parseTheme("dark")).toBe("instrument");
    expect(parseTheme(42)).toBe("instrument");
  });
});

describe("accountThemeSchema (THEME-3)", () => {
  it("accepts each supported theme", () => {
    for (const theme of THEMES) {
      expect(accountThemeSchema.safeParse({ theme })).toEqual({ success: true, data: { theme } });
    }
  });

  it("rejects unknown themes, wrong case, missing theme and extra fields", () => {
    const bad = accountThemeSchema.safeParse({ theme: "dark" });
    expect(bad.success).toBe(false);
    if (!bad.success) expect(toFieldErrors(bad.error).map((e) => e.path)).toContain("theme");

    expect(accountThemeSchema.safeParse({ theme: "Paper" }).success).toBe(false);
    expect(accountThemeSchema.safeParse({}).success).toBe(false);
    expect(accountThemeSchema.safeParse({ theme: "paper", userId: "someone" }).success).toBe(false);
  });
});

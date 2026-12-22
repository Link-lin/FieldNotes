import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import prettier from "prettier";
import { describe, expect, it } from "vitest";

const ROOT = resolve(process.cwd());
const SRC_DIR = join(ROOT, "src");

/** Exact documented theme-art CSS modules allowed to use `:global([data-theme=...])` (themes-v1.md). */
const ALLOWED_DATA_THEME_MODULES = new Set([
  "src/features/dashboard/Dashboard/Globe/GlobeControls/GlobeControls.module.css",
  "src/features/dashboard/Dashboard/StatusCard/StatusCard.module.css",
  "src/features/trips/TripPage/DaySection/DaySection.module.css",
  "src/features/trips/TripPage/MapPanel/DayMap/DayMap.module.css",
  "src/features/trips/TripPage/TripHeader/TripHeader.module.css",
]);

function walk(dir: string, ext: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, ext, out);
    else if (full.endsWith(ext)) out.push(full);
  }
  return out;
}

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

function stripAtPrintBlocks(css: string): string {
  let out = "";
  let i = 0;
  while (i < css.length) {
    const idx = css.indexOf("@media print", i);
    if (idx === -1) {
      out += css.slice(i);
      break;
    }
    out += css.slice(i, idx);
    const open = css.indexOf("{", idx);
    if (open === -1) break;
    let depth = 0;
    let j = open;
    for (; j < css.length; j++) {
      if (css[j] === "{") depth++;
      else if (css[j] === "}") {
        depth--;
        if (depth === 0) {
          j++;
          break;
        }
      }
    }
    i = j;
  }
  return out;
}

describe("CSS & theme static integrity", () => {
  const cssFiles = walk(SRC_DIR, ".css");
  const moduleCssFiles = cssFiles.filter((f) => f.endsWith(".module.css"));
  const tsxFiles = walk(SRC_DIR, ".tsx");

  it("parses every stylesheet cleanly with balanced braces, zero empty blocks, and zero crammed single-line rules", async () => {
    const failures: string[] = [];

    for (const file of cssFiles) {
      const rel = relative(ROOT, file);
      const raw = readFileSync(file, "utf8");

      try {
        await prettier.format(raw, { filepath: file, printWidth: 120 });
      } catch (err) {
        failures.push(`${rel}: Prettier CSS parse failed (${err instanceof Error ? err.message : String(err)})`);
      }

      const clean = stripComments(raw);
      let depth = 0;
      for (const ch of clean) {
        if (ch === "{") depth++;
        else if (ch === "}") depth--;
        if (depth < 0) {
          failures.push(`${rel}: unmatched closing brace`);
          break;
        }
      }
      if (depth !== 0) failures.push(`${rel}: unclosed brace(s) at EOF (depth=${depth})`);

      if (/@(?:media|keyframes)[^{]*\{[^{]*\{\s*\}/.test(clean)) {
        failures.push(`${rel}: contains empty nested @media/@keyframes { } block`);
      }

      for (const [idx, line] of raw.split("\n").entries()) {
        if (line.length > 120 && line.includes("{") && line.includes(";") && line.includes("}")) {
          failures.push(`${rel}:${idx + 1}: crammed single-line rule (${line.length} chars)`);
        }
      }
    }

    expect(failures).toEqual([]);
  });

  it("resolves every styles.<class> reference in TSX against its imported CSS module", () => {
    const missing: string[] = [];

    for (const file of tsxFiles) {
      const rel = relative(ROOT, file);
      const src = readFileSync(file, "utf8");
      const imp = src.match(/import\s+styles\s+from\s+["'](\.[^"']+\.module\.css)["']/);
      if (!imp) continue;

      const cssPath = resolve(dirname(file), imp[1]!);
      const css = stripComments(readFileSync(cssPath, "utf8"));
      const defined = new Set([...css.matchAll(/\.([a-zA-Z_][a-zA-Z0-9_-]*)/g)].map((m) => m[1]!));

      for (const ref of src.matchAll(/\bstyles\.([a-zA-Z_][a-zA-Z0-9_-]*)/g)) {
        const cls = ref[1]!;
        if (!defined.has(cls)) missing.push(`${rel} -> styles.${cls} missing in ${relative(ROOT, cssPath)}`);
      }
    }

    expect(missing).toEqual([]);
  });

  it("enforces role-token, typography, theme-art, and checkbox contracts across all CSS modules", () => {
    const violations: string[] = [];
    const colorPattern = /#[0-9a-fA-F]{3,8}\b|\b(?:rgb|rgba|hsl|hsla|oklch)\(/;
    const legacyTokenPattern =
      /var\(--(?:paper|line|ctl|vermilion|forest|pass|ocean|land|serif|sans|mono)(?:-|\))|var\(--card\)/;
    const fontFamilyValuePattern = /font-family\s*:\s*([^;}]+)/;
    const allowedFontFamilyValue = /^(?:var\(--(?:font-|label-font)[^)]*\)|inherit)$/;
    const badTextColorPattern = /(?:^|[\s{;])color\s*:\s*var\(--(?:accent|positive)\)/;
    const unclamped2xsPattern = /font-size\s*:\s*var\(--text-2xs\)/;
    const accentColorOverridePattern = /\baccent-color\s*:/;
    const spaceTokenByPx: Record<string, string> = {
      "4px": "--space-1",
      "8px": "--space-2",
      "12px": "--space-3",
      "16px": "--space-4",
      "20px": "--space-5",
      "24px": "--space-6",
      "28px": "--space-7",
      "32px": "--space-8",
      "40px": "--space-10",
    };
    const gapDeclPattern = /(?:^|[\s{;])(?:(?:row|column)-)?gap\s*:\s*([^;}]+)/;

    for (const file of moduleCssFiles) {
      const rel = relative(ROOT, file);
      const clean = stripComments(readFileSync(file, "utf8"));
      const nonPrint = stripAtPrintBlocks(clean);

      if (/\[data-theme\b/.test(clean) && !ALLOWED_DATA_THEME_MODULES.has(rel)) {
        violations.push(`${rel}: unauthorized [data-theme] selector outside documented theme-art allowlist`);
      }

      for (const [idx, line] of nonPrint.split("\n").entries()) {
        const trimmed = line.trim();
        if (colorPattern.test(trimmed)) violations.push(`${rel}:${idx + 1}: raw color (${trimmed})`);
        if (legacyTokenPattern.test(trimmed)) violations.push(`${rel}:${idx + 1}: legacy token (${trimmed})`);
        const ffMatch = trimmed.match(fontFamilyValuePattern);
        if (ffMatch && !allowedFontFamilyValue.test(ffMatch[1]!.trim())) {
          violations.push(`${rel}:${idx + 1}: raw font-family (${trimmed})`);
        }
        if (badTextColorPattern.test(trimmed)) {
          violations.push(`${rel}:${idx + 1}: non-ink accent/positive text color (${trimmed})`);
        }
        if (unclamped2xsPattern.test(trimmed)) {
          violations.push(`${rel}:${idx + 1}: unclamped var(--text-2xs); use max(var(--text-2xs), var(--label-min))`);
        }
        if (accentColorOverridePattern.test(trimmed)) {
          violations.push(`${rel}:${idx + 1}: accent-color override breaks @layer base checkbox contract (${trimmed})`);
        }
        const gapMatch = trimmed.match(gapDeclPattern);
        if (gapMatch) {
          for (const part of gapMatch[1]!.trim().split(/\s+/)) {
            const token = spaceTokenByPx[part];
            if (token) {
              violations.push(`${rel}:${idx + 1}: literal gap ${part}; use var(${token}) (${trimmed})`);
            }
          }
        }
      }
    }

    expect(violations).toEqual([]);

    const buttonCss = readFileSync(join(SRC_DIR, "components/ui/Button/Button.module.css"), "utf8");
    expect(buttonCss).toMatch(/@media\s*\(pointer:\s*coarse\)\s*\{[^}]*\.button\b[^}]*min-height:\s*44px/);

    const tokens = readFileSync(join(SRC_DIR, "styles/tokens.css"), "utf8");
    expect(tokens).toMatch(/--seg-duration:\s*0s;/);

    const motion = readFileSync(join(SRC_DIR, "styles/motion.css"), "utf8");
    expect(motion).toMatch(/@media\s*\(prefers-reduced-motion:\s*reduce\)/);
  });

  it("keeps the body font to real weights: an in-between one renders as a smeared bold", () => {
    const real = new Set(["400", "500", "600"]);
    const weights = /(?:font-weight\s*:\s*|\bfont\s*:\s*)(\d{3}|bold|bolder|lighter)\b/g;
    const violations: string[] = [];
    for (const file of moduleCssFiles) {
      // Only the display font (Archivo, variable) takes the weights in between.
      for (const [rule] of stripComments(readFileSync(file, "utf8")).matchAll(/\{[^{}]*\}/g)) {
        if (rule.includes("var(--font-display)")) continue;
        for (const [, weight] of rule.matchAll(weights)) {
          if (!real.has(weight!)) violations.push(`${relative(ROOT, file)}: font-weight ${weight}`);
        }
      }
    }

    const tokens = readFileSync(join(SRC_DIR, "styles/tokens.css"), "utf8");
    const instrument = tokens.slice(0, tokens.indexOf('[data-theme="paper"]'));
    for (const [, name, weight] of instrument.matchAll(/(--(?!display)[a-z-]*weight[a-z-]*)\s*:\s*(\d+)/g)) {
      if (!real.has(weight!)) violations.push(`styles/tokens.css: ${name}: ${weight}`);
    }

    expect(violations).toEqual([]);
  });

  it("avoids fixed literal inline styles in UI components (inline styles must carry runtime-computed values)", () => {
    const fixedInline: string[] = [];
    // Match `style={{ prop: "literal", ... }}` where every value is a static string or plain number literal.
    const staticObjPattern =
      /style=\{\{\s*(?:[a-zA-Z_$][\w$]*\s*:\s*(?:"[^"]*"|'[^']*'|-?\d+(?:\.\d+)?)\s*,?\s*)+\}\}/g;

    for (const file of tsxFiles) {
      const rel = relative(ROOT, file);
      if (!rel.startsWith("src/components/") && !rel.startsWith("src/features/")) continue;
      const src = readFileSync(file, "utf8");
      for (const m of src.matchAll(staticObjPattern)) {
        fixedInline.push(`${rel}: ${m[0]}`);
      }
    }

    expect(fixedInline).toEqual([]);
  });
});

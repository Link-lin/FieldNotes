import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import prettier from "prettier";
import { describe, expect, it } from "vitest";

const ROOT = resolve(process.cwd());
const SRC_DIR = join(ROOT, "src");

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

  it("keeps feature CSS modules free of raw colors outside @media print and preserves core theme/motion invariants", () => {
    const rawColorLeaks: string[] = [];
    const colorPattern = /#[0-9a-fA-F]{3,8}\b|\b(?:rgb|rgba|hsl|hsla|oklch)\(/;

    for (const file of cssFiles) {
      if (!file.endsWith(".module.css")) continue;
      const rel = relative(ROOT, file);
      const nonPrint = stripAtPrintBlocks(stripComments(readFileSync(file, "utf8")));
      for (const [idx, line] of nonPrint.split("\n").entries()) {
        if (colorPattern.test(line)) rawColorLeaks.push(`${rel}:${idx + 1}: ${line.trim()}`);
      }
    }

    expect(rawColorLeaks).toEqual([]);

    const tokens = readFileSync(join(SRC_DIR, "styles/tokens.css"), "utf8");
    expect(tokens).toMatch(/--seg-duration:\s*0s;/);

    const motion = readFileSync(join(SRC_DIR, "styles/motion.css"), "utf8");
    expect(motion).toMatch(/@media\s*\(prefers-reduced-motion:\s*reduce\)/);
  });
});

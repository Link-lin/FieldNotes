import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(process.cwd());
const SRC_DIR = join(ROOT, "src");

/** API routes that legitimately cannot use route()/publicRoute() (OAuth redirects, Auth.js catch-all, health, bearer cron). */
const ALLOWED_RAW_API_ROUTES = new Set([
  "src/app/api/auth/[...nextauth]/route.ts",
  "src/app/api/health/route.ts",
  "src/app/api/integrations/gmail/callback/route.ts",
  "src/app/api/integrations/gmail/connect/route.ts",
  "src/app/api/internal/reminders/run/route.ts",
]);

/** Pure helpers/types/auth-config under src/server that intentionally omit `import "server-only"`. */
const ALLOWED_NO_SERVER_ONLY = new Set([
  "src/server/auth/auth.ts",
  "src/server/core/db/schema.ts",
  "src/server/core/mail-html.ts",
  "src/server/modules/gmail/scrub.ts",
  "src/server/modules/invitations/invitations.email.ts",
  "src/server/modules/places/geocode.rules.ts",
  "src/server/modules/reminders/reminders.email.ts",
  "src/server/modules/usage/usage.rules.ts",
]);

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

function runtimeImportsOf(source: string): string[] {
  const results: string[] = [];
  for (const match of source.matchAll(/^\s*import\s+(?!type\b)(?:[^;]*?\s+from\s+)?["']([^"']+)["']/gm)) {
    results.push(match[1]!);
  }
  return results;
}

describe("Architecture & security boundary invariants", () => {
  const allTsFiles = walk(SRC_DIR).filter((f) => /\.(?:ts|tsx)$/.test(f));

  it("wraps every standard API route handler with route() or publicRoute() for session, CSRF origin, and no-store guarantees", () => {
    const apiRoutes = walk(join(SRC_DIR, "app/api")).filter((f) => f.endsWith("route.ts"));
    const unwrapped: string[] = [];
    const directRepo: string[] = [];

    for (const file of apiRoutes) {
      const rel = relative(ROOT, file);
      const src = readFileSync(file, "utf8");
      const usesWrapper = /\b(?:route|publicRoute)\s*(?:<[\s\S]*?>)?\s*\(/.test(src);
      if (!usesWrapper && !ALLOWED_RAW_API_ROUTES.has(rel)) unwrapped.push(rel);
      if (runtimeImportsOf(src).some((spec) => spec.endsWith(".repository"))) directRepo.push(rel);
    }

    expect(apiRoutes.length).toBeGreaterThan(0);
    expect(unwrapped).toEqual([]);
    expect(directRepo).toEqual([]);
  });

  it("enforces module layer isolation across server, shared, and client directories", () => {
    const violations: string[] = [];

    for (const file of allTsFiles) {
      const rel = relative(ROOT, file);
      const src = readFileSync(file, "utf8");
      const imports = runtimeImportsOf(src);

      if (rel.startsWith("src/components/") || rel.startsWith("src/features/") || rel.startsWith("src/lib/")) {
        for (const imp of imports) {
          if (imp.startsWith("@/server/") || imp === "kysely" || imp === "pg") {
            violations.push(`${rel}: client/UI code must not import ${imp}`);
          }
        }
      }

      if (rel.startsWith("src/shared/")) {
        for (const imp of imports) {
          if (/^@\/(?:server|features|components|lib)\/|^(?:react|next|kysely|pg)(?:\/|$)/.test(imp)) {
            violations.push(`${rel}: shared domain code must not import ${imp}`);
          }
        }
      }

      if (rel.startsWith("src/server/modules/") && rel.endsWith(".service.ts")) {
        for (const imp of imports) {
          if (imp === "next" || imp.startsWith("next/")) {
            violations.push(`${rel}: service must not import ${imp}`);
          }
        }
      }

      if (rel.startsWith("src/server/modules/") && rel.endsWith(".repository.ts")) {
        for (const imp of imports) {
          if (imp === "next" || imp.startsWith("next/") || imp === "@/server/auth/access") {
            violations.push(`${rel}: repository must not import ${imp}`);
          }
        }
      }

      if (rel.startsWith("src/server/modules/") && rel.endsWith(".rules.ts")) {
        for (const imp of imports) {
          if (
            imp === "next" ||
            imp.startsWith("next/") ||
            imp.startsWith("@/server/core/db") ||
            imp === "kysely" ||
            imp === "pg"
          ) {
            violations.push(`${rel}: pure *.rules.ts must not have runtime import ${imp}`);
          }
        }
      }
    }

    expect(violations).toEqual([]);
  });

  it('guards server runtime modules with `import "server-only"`', () => {
    const serverFiles = walk(join(SRC_DIR, "server")).filter((f) => f.endsWith(".ts"));
    const missing: string[] = [];

    for (const file of serverFiles) {
      const rel = relative(ROOT, file);
      if (ALLOWED_NO_SERVER_ONLY.has(rel)) continue;
      const src = readFileSync(file, "utf8");
      if (!/import\s+["']server-only["']/.test(src)) missing.push(rel);
    }

    expect(missing).toEqual([]);
  });

  it("keeps exact decimal/BigInt money math free of parseFloat in shared money and FX modules", () => {
    const moneyFiles = [join(SRC_DIR, "shared/money.ts"), join(SRC_DIR, "server/modules/trips/fx.service.ts")];
    const leaks: string[] = [];

    for (const file of moneyFiles) {
      const rel = relative(ROOT, file);
      const src = readFileSync(file, "utf8");
      if (/\bparseFloat\s*\(/.test(src)) leaks.push(rel);
    }

    expect(leaks).toEqual([]);
  });
});

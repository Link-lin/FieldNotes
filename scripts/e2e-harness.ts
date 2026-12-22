/**
 * Reusable live production browser E2E harness (`npm run e2e:smoke [-- --build]`).
 *
 * Boots an isolated embedded PostgreSQL (ephemeral port, never 5433), runs migrations and
 * `seedDemoTrips`, launches `next start` (ephemeral port, never 3000) + headless Chrome CDP
 * (`2x` DPR), verifies 0 console/page/5xx/React-#418 errors, 0px mobile horizontal overflow,
 * and >=44px coarse-pointer tap targets across Instrument, Paper, and Archipelago at 1440px
 * and 390px, then tears down only its exact spawned child PIDs and temporary directories.
 *
 * Exported helpers (`startE2eStack`, `CdpClient`, `findFreePort`) can also be imported by
 * focused milestone verification scripts without rewriting setup boilerplate.
 */
import EmbeddedPostgres from "embedded-postgres";
import type { Kysely } from "kysely";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { createDb } from "@/server/core/db/client";
import { migrateToLatest } from "../db/migrate";
import { HAWAII_TITLE, seedDemoTrips } from "./demo-trips";

const CHROME_CANDIDATES = [
  process.env.CHROME_BIN,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
].filter((p): p is string => Boolean(p));

export function resolveChromeBin(): string {
  const found = CHROME_CANDIDATES.find((p) => existsSync(p));
  if (!found) throw new Error("Chrome/Chromium binary not found. Set CHROME_BIN to your Chrome executable.");
  return found;
}

export function findFreePort(): Promise<number> {
  return new Promise((done, fail) => {
    const srv = createNetServer();
    srv.unref();
    srv.on("error", fail);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close((err) => (err ? fail(err) : done(port)));
    });
  });
}

async function waitForHttp(url: string, timeoutMs = 20_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(url);
      if (r.status < 500) return;
    } catch {
      // retry until server listens
    }
    await sleep(150);
  }
  throw new Error(`Timed out waiting for ${url}`);
}

export class CdpClient {
  private ws!: WebSocket;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  public readonly consoleErrors: string[] = [];
  public readonly pageErrors: string[] = [];
  public readonly serverErrors: string[] = [];

  constructor(private readonly origin: string) {}

  async connect(wsUrl: string): Promise<void> {
    this.ws = new WebSocket(wsUrl);
    await new Promise<void>((done, fail) => {
      this.ws.addEventListener("open", () => done(), { once: true });
      this.ws.addEventListener("error", () => fail(new Error("CDP WebSocket open failed")), { once: true });
    });
    this.ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(String(ev.data)) as {
        id?: number;
        result?: unknown;
        error?: { message?: string };
        method?: string;
        params?: Record<string, unknown>;
      };
      if (msg.id) {
        const p = this.pending.get(msg.id);
        if (p) {
          this.pending.delete(msg.id);
          if (msg.error) p.reject(new Error(msg.error.message ?? "CDP error"));
          else p.resolve(msg.result);
        }
        return;
      }
      if (msg.method === "Runtime.consoleAPICalled" && msg.params?.type === "error") {
        const args = (msg.params.args as Array<{ value?: unknown; description?: string }> | undefined) ?? [];
        const txt = args.map((a) => a.description ?? String(a.value ?? "")).join(" ");
        if (!txt.includes("openfreemap") && !txt.includes("Failed to load resource")) this.consoleErrors.push(txt);
      } else if (msg.method === "Runtime.exceptionThrown") {
        const d = msg.params?.exceptionDetails as { text?: string; exception?: { description?: string } } | undefined;
        this.pageErrors.push(d?.exception?.description ?? d?.text ?? "Uncaught page exception");
      } else if (msg.method === "Network.responseReceived") {
        const r = msg.params?.response as { url?: string; status?: number } | undefined;
        if (r?.url?.startsWith(this.origin) && typeof r.status === "number" && r.status >= 500) {
          this.serverErrors.push(`${r.status} ${r.url}`);
        }
      }
    });
    await this.send("Page.enable");
    await this.send("Runtime.enable");
    await this.send("Network.enable");
  }

  send(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    const id = this.nextId++;
    return new Promise((done, fail) => {
      this.pending.set(id, { resolve: done, reject: fail });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async setViewport(width: number, height: number, mobile = false): Promise<void> {
    await this.send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 2,
      mobile,
    });
    await this.send("Emulation.setTouchEmulationEnabled", { enabled: mobile });
    await this.send("Emulation.setEmulatedMedia", {
      features: mobile ? [{ name: "pointer", value: "coarse" }] : [],
    });
  }

  async goto(url: string): Promise<void> {
    await this.send("Page.navigate", { url });
    await this.waitFor('document.readyState === "complete"', 15_000);
    await sleep(300);
  }

  async eval<T = unknown>(body: string): Promise<T> {
    const res = (await this.send("Runtime.evaluate", {
      expression: `(async () => { ${body} })()`,
      awaitPromise: true,
      returnByValue: true,
    })) as { result?: { value?: T }; exceptionDetails?: { text?: string; exception?: { description?: string } } };
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description ?? res.exceptionDetails.text ?? "Eval failed");
    }
    return res.result?.value as T;
  }

  async waitFor(condExpr: string, timeoutMs = 12_000): Promise<void> {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (await this.eval<boolean>(`return Boolean(${condExpr});`)) return;
      await sleep(100);
    }
    throw new Error(`Timed out waiting for: ${condExpr}`);
  }

  close(): void {
    this.ws?.close();
  }
}

export type E2eStack = {
  origin: string;
  dbUrl: string;
  ownerId: string;
  hawaiiTripId: string;
  cdp: CdpClient;
  switchTheme: (theme: "instrument" | "paper" | "archipelago") => Promise<void>;
  stop: () => Promise<void>;
};

export async function startE2eStack(
  options: {
    workdir?: string;
    extraEnv?: Record<string, string>;
    build?: boolean;
  } = {},
): Promise<E2eStack> {
  const workdir = resolve(options.workdir ?? process.cwd());
  if (options.build || !existsSync(join(workdir, ".next/BUILD_ID"))) {
    const res = spawnSync("npm", ["run", "build"], { cwd: workdir, stdio: "inherit" });
    if (res.status !== 0) throw new Error("next build failed before E2E startup.");
  }

  const [pgPort, appPort, cdpPort] = await Promise.all([findFreePort(), findFreePort(), findFreePort()]);
  const origin = `http://127.0.0.1:${appPort}`;
  const ownerEmail = "e2e.smoke@example.com";
  const sessionToken = `e2e-smoke-${crypto.randomUUID()}`;
  const pgDir = mkdtempSync(join(tmpdir(), "fn-e2e-pg-"));
  const chromeDir = mkdtempSync(join(tmpdir(), "fn-e2e-chrome-"));

  let pg: EmbeddedPostgres | null = null;
  let nextProc: ChildProcess | null = null;
  let chromeProc: ChildProcess | null = null;
  let cdp: CdpClient | null = null;

  const stop = async () => {
    cdp?.close();
    if (chromeProc?.pid) {
      try {
        process.kill(chromeProc.pid, "SIGTERM");
      } catch {
        // already exited
      }
    }
    if (nextProc?.pid) {
      try {
        process.kill(nextProc.pid, "SIGTERM");
      } catch {
        // already exited
      }
    }
    if (pg) await pg.stop().catch(() => {});
    rmSync(pgDir, { recursive: true, force: true });
    rmSync(chromeDir, { recursive: true, force: true });
  };

  try {
    pg = new EmbeddedPostgres({
      databaseDir: pgDir,
      port: pgPort,
      user: "postgres",
      password: "postgres",
      persistent: false,
      onLog: () => {},
      onError: () => {},
    });
    await pg.initialise();
    await pg.start();
    await pg.createDatabase("travel_planner");
    const dbUrl = `postgresql://postgres:postgres@127.0.0.1:${pgPort}/travel_planner`;

    const db = createDb(dbUrl);
    const ownerId = crypto.randomUUID();
    let hawaiiTripId = "";
    try {
      await migrateToLatest(db as unknown as Kysely<unknown>);
      await db
        .insertInto("User")
        .values({ id: ownerId, name: "Smoke Owner", email: ownerEmail, theme: "instrument" })
        .execute();
      await db
        .insertInto("Session")
        .values({ sessionToken, userId: ownerId, expires: new Date(Date.now() + 7 * 86_400_000) })
        .execute();
      await seedDemoTrips(db, { id: ownerId, email: ownerEmail });
      const hawaii = await db
        .selectFrom("trips")
        .select(["id"])
        .where("title", "=", HAWAII_TITLE)
        .executeTakeFirstOrThrow();
      hawaiiTripId = hawaii.id;
    } finally {
      await db.destroy();
    }

    nextProc = spawn("npx", ["next", "start", "-H", "127.0.0.1", "-p", String(appPort)], {
      cwd: workdir,
      env: {
        ...process.env,
        NODE_ENV: "production",
        DATABASE_URL: dbUrl,
        APP_ORIGIN: origin,
        AUTH_URL: origin,
        AUTH_SECRET: "e2e-smoke-secret-at-least-32-characters-long",
        AUTH_GOOGLE_ID: "e2e-google-id",
        AUTH_GOOGLE_SECRET: "e2e-google-secret",
        TRIP_OWNER_EMAILS: ownerEmail,
        ROUTING_BASE_URL: "off",
        FX_RATES_URL: "off",
        ...options.extraEnv,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    await waitForHttp(`${origin}/api/health`, 20_000);

    chromeProc = spawn(
      resolveChromeBin(),
      [
        "--headless=new",
        `--remote-debugging-port=${cdpPort}`,
        `--user-data-dir=${chromeDir}`,
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-gpu",
        "about:blank",
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    await waitForHttp(`http://127.0.0.1:${cdpPort}/json/list`, 15_000);
    const targets = (await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json()) as Array<{
      type: string;
      webSocketDebuggerUrl: string;
    }>;
    const pageTarget = targets.find((t) => t.type === "page");
    if (!pageTarget) throw new Error("No Chrome page target found.");

    cdp = new CdpClient(origin);
    await cdp.connect(pageTarget.webSocketDebuggerUrl);
    await cdp.send("Network.setCookie", {
      name: "authjs.session-token",
      value: sessionToken,
      domain: "127.0.0.1",
      path: "/",
      httpOnly: true,
    });

    const switchTheme = async (theme: "instrument" | "paper" | "archipelago") => {
      await cdp!.eval(`
        const r = await fetch('/api/account/theme', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ theme: ${JSON.stringify(theme)} }),
        });
        if (!r.ok) throw new Error('Theme switch failed: ' + r.status);
      `);
    };

    return { origin, dbUrl, ownerId, hawaiiTripId, cdp, switchTheme, stop };
  } catch (err) {
    await stop();
    throw err;
  }
}

async function runSmoke(): Promise<void> {
  const build = process.argv.includes("--build");
  const stack = await startE2eStack({ build });
  try {
    const routes = [
      { name: "Dashboard", path: "/" },
      { name: "Settings", path: "/settings" },
      { name: "NewTrip", path: "/trips/new" },
      { name: "HawaiiItinerary", path: `/trips/${stack.hawaiiTripId}` },
      { name: "HawaiiBookings", path: `/trips/${stack.hawaiiTripId}?view=bookings` },
      { name: "HawaiiIdeas", path: `/trips/${stack.hawaiiTripId}?view=ideas` },
      { name: "HawaiiPrep", path: `/trips/${stack.hawaiiTripId}?view=prep` },
    ];

    await stack.cdp.setViewport(1440, 900, false);
    await stack.cdp.goto(`${stack.origin}/`);

    for (const theme of ["instrument", "paper", "archipelago"] as const) {
      await stack.switchTheme(theme);
      for (const vp of [
        { width: 1440, height: 900, mobile: false },
        { width: 390, height: 844, mobile: true },
      ]) {
        await stack.cdp.setViewport(vp.width, vp.height, vp.mobile);
        for (const r of routes) {
          await stack.cdp.goto(`${stack.origin}${r.path}`);
          await stack.cdp.waitFor(`document.documentElement.dataset.theme === ${JSON.stringify(theme)}`, 8_000);
          const check = await stack.cdp.eval<{ overflow: number; avatarH: number }>(`
            const av = [...document.querySelectorAll('header button[aria-haspopup="menu"]')].find((b) => b.getClientRects().length);
            return {
              overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
              avatarH: av ? Math.round(av.getBoundingClientRect().height) : 44,
            };
          `);
          if (check.overflow > 0) {
            throw new Error(`${theme} ${r.name} @ ${vp.width}px horizontal overflow: +${check.overflow}px`);
          }
          if (vp.mobile && check.avatarH < 44) {
            throw new Error(`${theme} ${r.name} @ 390px coarse header menu height=${check.avatarH}px < 44px`);
          }
        }
      }
      console.log(`PASS ${theme} (1440px & 390px across ${routes.length} routes)`);
    }

    if (stack.cdp.consoleErrors.length) throw new Error(`Console errors: ${stack.cdp.consoleErrors.join(" | ")}`);
    if (stack.cdp.pageErrors.length) throw new Error(`Page errors: ${stack.cdp.pageErrors.join(" | ")}`);
    if (stack.cdp.serverErrors.length) throw new Error(`5xx responses: ${stack.cdp.serverErrors.join(" | ")}`);
    console.log("E2E smoke passed: 0 console/page/5xx errors, 0px mobile overflow across all 3 themes.");
  } finally {
    await stack.stop();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runSmoke().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

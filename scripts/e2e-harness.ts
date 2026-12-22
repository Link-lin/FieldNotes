/**
 * Reusable live production browser E2E harness (`npm run e2e:smoke [-- --build]`).
 *
 * Boots an isolated embedded PostgreSQL (ephemeral port, never 5433), runs migrations and
 * `seedDemoTrips`, launches `next start` (ephemeral port, never 3000) + headless Chrome CDP
 * (`2x` DPR), verifies 0 console/page/5xx/React-#418 errors, 0px mobile horizontal overflow,
 * >=44px coarse-pointer tap targets and no axe-core violations (WCAG 2.2 AA, one main, one h1)
 * across Instrument, Paper, and Archipelago at 1440px and 390px, then tears down only its exact
 * spawned child PIDs and temporary directories.
 *
 * Exported helpers (`startE2eStack`, `CdpClient`, `findFreePort`) can also be imported by
 * focused milestone verification scripts without rewriting setup boilerplate.
 */
import EmbeddedPostgres from "embedded-postgres";
import type { Kysely } from "kysely";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer as createHttpServer } from "node:http";
import { createServer as createNetServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { CACHE } from "@/lib/offline/caches";
import { createDb } from "@/server/core/db/client";
import { migrateToLatest } from "../db/migrate";
import { HAWAII_TITLE, seedDemoTrips } from "./demo-trips";
import { itemDto } from "@/server/modules/items/items.mapper";
import { saveHours } from "@/server/modules/places/hours.service";
import { hoursPlace } from "@/shared/opening-hours";

const CHROME_CANDIDATES = [
  process.env.CHROME_BIN,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
].filter((p): p is string => Boolean(p));

const AXE_SOURCE = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
const AXE_OPTIONS = {
  runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"] },
  rules: { "landmark-one-main": { enabled: true }, "page-has-heading-one": { enabled: true } },
};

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

/**
 * Stands in for Open-Meteo, so the smoke run never calls it: dry days everywhere, with rain from one to six in the
 * afternoon, Hawaiian time, every day.
 */
async function startForecastServer(): Promise<{ url: string; close: () => void }> {
  const server = createHttpServer((req, res) => {
    const places = new URL(req.url!, "http://forecast").searchParams.get("latitude")!.split(",");
    const start = (Math.floor(Date.now() / 86_400_000) - 1) * 86_400;
    const time = Array.from({ length: 13 * 24 }, (_, h) => start + h * 3600);
    // Rain and its chance are for the hour before each time.
    const wet = time.map((t) => {
      const hour = new Date((t - 11 * 3600) * 1000).getUTCHours();
      return hour >= 13 && hour < 18;
    });
    const hourly = {
      time,
      temperature_2m: time.map(() => 24),
      weather_code: wet.map((w) => (w ? 63 : 2)),
      precipitation_probability: wet.map((w) => (w ? 90 : 5)),
      precipitation: wet.map((w) => (w ? 2 : 0)),
    };
    const answers = places.map(() => ({ hourly }));
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(answers.length === 1 ? answers[0] : answers));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, close: () => void server.close() };
}

export class CdpClient {
  private ws!: WebSocket;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  public readonly consoleErrors: string[] = [];
  public readonly pageErrors: string[] = [];
  public readonly serverErrors: string[] = [];
  /** What moved the page, and what was done to it meanwhile: printed when a run fails. */
  public readonly navigations: string[] = [];
  private mainFrame = "";
  private awaitingLoad: Array<() => void> = [];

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
      } else if (msg.method === "Page.loadEventFired") {
        this.awaitingLoad.splice(0).forEach((loaded) => loaded());
      } else if (msg.method?.startsWith("Page.") || msg.method === "Network.requestWillBeSent") {
        this.recordNavigation(msg.method, msg.params ?? {});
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
    const { frameTree } = (await this.send("Page.getFrameTree")) as { frameTree: { frame: { id: string } } };
    this.mainFrame = frameTree.frame.id;
  }

  note(line: string): void {
    this.navigations.push(`${new Date().toISOString().slice(11, 23)} ${line}`);
    if (this.navigations.length > 200) this.navigations.shift();
  }

  private recordNavigation(method: string, params: Record<string, unknown>): void {
    const p = params as {
      frameId?: string;
      frame?: { id: string; parentId?: string; url: string };
      url?: string;
      reason?: string;
      type?: string;
      request?: { url: string };
      initiator?: { type: string; url?: string; stack?: { callFrames: Array<{ url: string; lineNumber: number }> } };
      redirectResponse?: unknown;
    };
    if ((p.frame?.id ?? p.frameId) !== this.mainFrame) return;
    if (method === "Page.frameNavigated") this.note(`navigated ${p.frame!.url}`);
    else if (method === "Page.navigatedWithinDocument") this.note(`within the document ${p.url}`);
    else if (method === "Page.frameRequestedNavigation") this.note(`page asks (${p.reason}) ${p.url}`);
    else if (method === "Network.requestWillBeSent" && p.type === "Document") {
      const at = p.initiator?.stack?.callFrames[0];
      const by = at ? `${at.url}:${at.lineNumber + 1}` : (p.initiator?.url ?? "");
      this.note(`document request ${p.request!.url} by ${p.initiator?.type} ${by}`.trimEnd());
    }
  }

  send(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    if (method === "Page.navigate" || method === "Page.reload") this.note(`harness: ${method} ${params.url ?? ""}`);
    if (method === "Network.emulateNetworkConditions") this.note(`harness: offline ${params.offline}`);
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

  /**
   * Does something that loads a page, and returns once it has loaded. Nothing may be asked of a page on its way out:
   * the question is answered by the old page, or fails with "Inspected target navigated or closed".
   */
  async loading(action: () => Promise<unknown>, timeoutMs = 15_000): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const loaded = new Promise<void>((done, fail) => {
      timer = setTimeout(() => fail(new Error("No page loaded")), timeoutMs);
      this.awaitingLoad.push(done);
    });
    try {
      await Promise.all([loaded, action()]);
    } finally {
      clearTimeout(timer);
    }
  }

  async goto(url: string): Promise<void> {
    await this.loading(() => this.send("Page.navigate", { url }));
    await sleep(300);
  }

  async reload(): Promise<void> {
    await this.loading(() => this.send("Page.reload"));
  }

  /** Waits until React has taken the element over: before that, a click or typing on server-rendered markup is lost. */
  async ready(selector: string): Promise<string> {
    const el = `document.querySelector(${JSON.stringify(selector)})`;
    await this.waitFor(`${el} && !${el}.disabled && Object.keys(${el}).some((key) => key.startsWith("__reactProps"))`);
    return el;
  }

  async click(selector: string): Promise<void> {
    const el = await this.ready(selector);
    await this.eval(`${el}.click()`);
  }

  async type(selector: string, text: string): Promise<void> {
    const el = await this.ready(selector);
    await this.eval(`${el}.focus()`);
    await this.send("Input.insertText", { text });
  }

  /** What axe-core finds once the page has loaded and stopped moving, one line per broken rule. */
  async accessibilityViolations(): Promise<string[]> {
    await this.waitFor(`!document.querySelector("[data-page-loading], [aria-busy=true]") && document.getAnimations()
      .every((a) => a.playState !== "running" || a.effect.getTiming().iterations === Infinity)`);
    await this.send("Runtime.evaluate", { expression: AXE_SOURCE });
    return this.eval<string[]>(`
      const { violations } = await axe.run(document, ${JSON.stringify(AXE_OPTIONS)});
      return violations.map((v) => v.id + " on " + v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(", "));
    `);
  }

  async eval<T = unknown>(body: string): Promise<T> {
    const res = (await this.send("Runtime.evaluate", {
      expression: `(async () => { ${body} })()`,
      awaitPromise: true,
      returnByValue: true,
    }).catch((err: Error) => {
      this.note(`harness: eval failed (${err.message}): ${body.slice(0, 160)}`);
      throw err;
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
  /** The app's server alone, to take it away and bring it back. */
  startServer: (env?: Record<string, string>) => Promise<void>;
  stopServer: () => Promise<void>;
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
  const forecasts = await startForecastServer();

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
    forecasts.close();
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

    // Node runs Next itself, so stopping this process stops the server.
    const next = join(workdir, "node_modules/next/dist/bin/next");
    const startServer = async (env: Record<string, string> = {}) => {
      nextProc = spawn(process.execPath, [next, "start", "-H", "127.0.0.1", "-p", String(appPort)], {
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
          WEATHER_BASE_URL: forecasts.url,
          ...options.extraEnv,
          ...env,
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      await waitForHttp(`${origin}/api/health`, 20_000);
      cdp?.note("harness: server up");
    };
    const stopServer = async () => {
      const exited = new Promise((done) => nextProc!.once("exit", done));
      // A graceful stop waits for every busy connection, and a page in view asks again every few seconds.
      nextProc!.kill("SIGKILL");
      await exited;
      cdp?.note("harness: server stopped");
    };
    await startServer();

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
    // Headless Chrome can report its only tab as hidden, and a hidden page draws no frames for React to start on.
    await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true });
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

    return { origin, dbUrl, ownerId, hawaiiTripId, cdp, switchTheme, startServer, stopServer, stop };
  } catch (err) {
    await stop();
    throw err;
  }
}

const setOffline = (cdp: CdpClient, offline: boolean, latency = 0) =>
  cdp.send("Network.emulateNetworkConditions", {
    offline,
    latency,
    downloadThroughput: -1,
    uploadThroughput: -1,
  });

/** Has the page read the clock as half past twelve at the destination on `date`; returns how to stop that. */
async function atHalfPastTwelve(cdp: CdpClient, date: string): Promise<() => Promise<unknown>> {
  const shift = Date.parse(`${date}T12:30:00-10:00`) - Date.now();
  const { identifier } = (await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
    source: `(()=>{const R=Date,s=${shift};window.Date=class extends R{constructor(...a){a.length?super(...a):super(R.now()+s)}static now(){return R.now()+s}}})()`,
  })) as { identifier: string };
  return () => cdp.send("Page.removeScriptToEvaluateOnNewDocument", { identifier });
}

/**
 * PLAN-13: a dinner before its place is listed to open is said on the row, in the checks and on the card, dismissing
 * the check silences all three, and without a server they are still there.
 */
async function runOpeningHours({ cdp, origin, dbUrl, startServer, stopServer }: E2eStack): Promise<void> {
  const db = createDb(dbUrl);
  let restoreClock: (() => Promise<unknown>) | null = null;
  try {
    const row = await db
      .selectFrom("plan_items")
      .innerJoin("trips", "trips.id", "plan_items.trip_id")
      .selectAll("plan_items")
      .where("trips.title", "like", "Kaua%")
      .where("plan_items.title", "like", "Dinner%")
      .executeTakeFirstOrThrow();
    const dinner = itemDto(row, "Pacific/Honolulu", row.local_date!);
    await saveHours(db, hoursPlace(dinner)!, {
      hours: "Mo-Su 19:00-22:00",
      osmUrl: "https://www.openstreetmap.org/node/1",
      countryCode: "us",
      state: "Hawaii",
    });
    await stopServer();
    await startServer({
      GEOAPIFY_API_KEY: "e2e-geoapify-key",
      NODE_OPTIONS: `--import ${new URL("./e2e-geoapify-stub.mjs", import.meta.url).href}`,
    });
    restoreClock = await atHalfPastTwelve(cdp, row.local_date!);

    const check = `[data-sanity-dismiss^="closed:${row.local_date}:18:00:${row.id}:"]`;
    const said = `document.querySelector('li[data-hl="${row.id}"] [data-listed]')?.textContent === "Listed to open at 19:00" && document.querySelector("[data-sky-listed]")?.textContent.includes("Listed to open at 19:00. Check before you go.")`;
    const silent = `!document.querySelector("[data-listed]") && !document.querySelector("[data-sky-listed]") && !document.querySelector(${JSON.stringify(check)})`;
    await cdp.setViewport(390, 844, true);
    await cdp.goto(`${origin}/trips/${row.trip_id}`);
    await cdp.waitFor(said);
    await cdp.click("[data-sanity-toggle]");
    await cdp.waitFor(`document.querySelector(${JSON.stringify(check)})`);
    const violations = await cdp.accessibilityViolations();
    if (violations.length) throw new Error(`Opening hours: ${violations.join(" | ")}`);
    await cdp.click(check);
    await cdp.waitFor(silent);
    await cdp.click("[data-sanity-restore]");
    await cdp.waitFor(said);

    await cdp.goto(`${origin}/`);
    await cdp.waitFor(
      `navigator.serviceWorker.controller && (await (await (await caches.open("${CACHE.private}")).match("/trips/${row.trip_id}", { ignoreVary: true }))?.text())?.includes("openstreetmap.org/node/1")`,
      60_000,
    );
    await stopServer();
    await setOffline(cdp, true);
    await cdp.loading(() => cdp.click(`a[href="/trips/${row.trip_id}"]`));
    await cdp.waitFor(said);
    await setOffline(cdp, false);
    await startServer();

    const errors = [...cdp.pageErrors, ...cdp.serverErrors];
    if (errors.length) throw new Error(`Opening hours: ${errors.join(" | ")}`);
    console.log("PASS opening hours (row, check and card; dismissed together; still there offline)");
  } finally {
    await db.deleteFrom("place_hours").execute();
    await restoreClock?.();
    await db.destroy();
  }
}

/**
 * TRIP-20: rain due on something outdoors this afternoon is said on the card and on the event, Something else puts the
 * indoor idea first, and without a server the line is still there.
 */
async function runWeather({ cdp, origin, dbUrl, startServer, stopServer }: E2eStack): Promise<void> {
  const db = createDb(dbUrl);
  let restoreClock: (() => Promise<unknown>) | null = null;
  try {
    const trip = await db
      .selectFrom("plan_items")
      .innerJoin("trips", "trips.id", "plan_items.trip_id")
      .select(["trips.id", "plan_items.local_date as today"])
      .where("trips.title", "like", "Kaua%")
      .where("plan_items.title", "like", "Dinner%")
      .executeTakeFirstOrThrow();
    await cdp.goto(`${origin}/`);
    const add = (kind: "items" | "ideas", body: object) =>
      cdp.eval<{ id: string }>(
        `const r = await fetch(${JSON.stringify(`/api/trips/${trip.id}/${kind}`)}, { method: "POST", headers: { "Content-Type": "application/json" }, body: ${JSON.stringify(JSON.stringify(body))} });
        if (!r.ok) throw new Error(await r.text());
        return r.json();`,
      );
    const lagoon = await add("items", {
      type: "activity",
      title: "Smoke lagoon",
      mapUrl: "https://www.google.com/maps/@22.2204,-159.5812,15z",
      localDate: trip.today,
      localTime: "15:00",
      bookingStatus: "not_required",
      location: null,
      notes: null,
      bookingDueDate: null,
      plannedPrice: null,
      paidPrice: null,
      confirmationRef: null,
      timeZone: null,
      timeDisambiguation: null,
      durationMinutes: null,
      links: [],
    });
    await add("ideas", { type: "activity", title: "Smoke museum" });
    restoreClock = await atHalfPastTwelve(cdp, trip.today!);

    const line = `document.querySelector("[data-sky-card] [data-weather]")?.textContent`;
    const warned = `${line}?.includes("during Smoke lagoon")`;
    await cdp.setViewport(390, 844, true);
    await cdp.goto(`${origin}/trips/${trip.id}`);
    await cdp.waitFor(warned);
    await cdp.waitFor(`document.querySelector('li[data-hl="${lagoon.id}"] [data-rain]')`);
    await cdp.click('[data-sky-action="else"]');
    await cdp.waitFor(
      `((li) => li?.textContent.includes("Smoke museum") && li.textContent.includes("Indoors"))(document.querySelector("[data-something-else] li"))`,
    );
    const violations = await cdp.accessibilityViolations();
    if (violations.length) throw new Error(`Weather: ${violations.join(" | ")}`);

    await cdp.goto(`${origin}/`);
    await cdp.waitFor(
      `navigator.serviceWorker.controller && localStorage.getItem("fn-weather:${trip.id}") && (await (await (await caches.open("${CACHE.private}")).match("/trips/${trip.id}", { ignoreVary: true }))?.text())?.includes("Smoke lagoon")`,
      60_000,
    );
    await stopServer();
    await setOffline(cdp, true);
    await cdp.loading(() => cdp.click(`a[href="/trips/${trip.id}"]`));
    await cdp.waitFor(warned);
    await startServer();
    await setOffline(cdp, false);

    const errors = [...cdp.pageErrors, ...cdp.serverErrors];
    if (errors.length) throw new Error(`Weather: ${errors.join(" | ")}`);
    console.log("PASS weather (warned on the card and the event, indoor idea first, still there offline)");
  } finally {
    // What follows starts from the demo trip as it was.
    await db.deleteFrom("plan_items").where("title", "=", "Smoke lagoon").execute();
    await db.deleteFrom("trip_ideas").where("title", "=", "Smoke museum").execute();
    await restoreClock?.();
    await db.destroy();
  }
}

/**
 * PLAN-11: 40 minutes behind with no signal. Running late, a skip and an idea placed from the sky card survive a
 * reload and are saved when the server is back. The page believes it is half past twelve at the destination.
 */
async function runLiveDay({ cdp, origin, dbUrl, startServer, stopServer }: E2eStack): Promise<void> {
  const db = createDb(dbUrl);
  let restoreClock: (() => Promise<unknown>) | null = null;
  try {
    const trip = await db
      .selectFrom("plan_items")
      .innerJoin("trips", "trips.id", "plan_items.trip_id")
      .select(["trips.id", "plan_items.local_date as today"])
      .where("trips.title", "like", "Kaua%")
      .where("plan_items.title", "like", "Dinner%")
      .executeTakeFirstOrThrow();
    restoreClock = await atHalfPastTwelve(cdp, trip.today!);

    const planned = async () =>
      (
        await db
          .selectFrom("plan_items")
          .select(["title", "local_time", "outcome"])
          .where("trip_id", "=", trip.id)
          .where("local_date", "=", trip.today)
          .where("deleted_at", "is", null)
          .execute()
      ).map((r) => `${r.title} ${r.local_time?.slice(0, 5)} ${r.outcome ?? "open"}`);
    const card = (text: string) =>
      cdp.waitFor(`document.querySelector("[data-sky-card]")?.textContent.includes("${text}")`);

    await cdp.setViewport(390, 844, true);
    await cdp.goto(`${origin}/trips/${trip.id}`);
    for (const line of ["13:00 Smoke beach", "14:00 Smoke garden"]) {
      await cdp.type(`[data-quick-add-input="${trip.today}"]`, line);
      await cdp.click(`[data-quick-add-submit="${trip.today}"]`);
      await cdp.waitFor(
        `document.querySelector("[data-timeline]").textContent.includes("${line.slice(6)}") && !document.querySelector("[data-timeline]").textContent.includes("Waiting to send")`,
      );
    }
    await cdp.goto(`${origin}/`);
    await cdp.waitFor(
      `navigator.serviceWorker.controller && (await (await (await caches.open("${CACHE.private}")).match("/trips/${trip.id}", { ignoreVary: true }))?.text())?.includes("Smoke garden")`,
      60_000,
    );

    await stopServer();
    await setOffline(cdp, true);
    // With no server the app loads the saved copy as a whole page (saved-navigation).
    await cdp.loading(() => cdp.click(`a[href="/trips/${trip.id}"]`));
    await card("Smoke beach");
    await cdp.click('[data-sky-action="late"]');
    await cdp.click('[data-late="30"]');
    await cdp.click("[data-late-apply]");
    await cdp.waitFor(`!document.querySelector("[data-running-late]")`);
    await cdp.click('[data-sky-action="skip"]');
    await card("Smoke garden");
    await cdp.click('[data-sky-action="else"]');
    await cdp.click("[data-something-else] [data-do-now]");
    // Asked only when the idea would run into what is next.
    await sleep(300);
    await cdp.eval(`document.querySelector("[data-clash-keep]")?.click()`);
    await cdp.waitFor(`!document.querySelector("[data-something-else]")`);
    const shown = `[...document.querySelectorAll("[data-timeline] li[data-hl]")].map((li) => li.textContent).join("|")`;
    const before = await cdp.eval<string>(`return ${shown}`);
    await cdp.reload();
    await cdp.waitFor(`${shown} === ${JSON.stringify(before)}`);
    if (!before.includes("Waiting to send")) throw new Error(`Live day: nothing shows as waiting (${before}).`);
    if ((await planned()).includes("Smoke beach 13:30 skipped")) {
      throw new Error("Live day: a change reached a stopped server.");
    }

    await startServer();
    await setOffline(cdp, false);
    await cdp.waitFor(`!${shown}.includes("Waiting to send")`, 45_000);
    const rows = await planned();
    for (const row of ["Smoke beach 13:30 skipped", "Smoke garden 14:30 open", " 12:45 open"]) {
      if (!rows.some((r) => r.endsWith(row))) throw new Error(`Live day: no "${row.trim()}" in ${rows.join(", ")}.`);
    }

    const errors = [...cdp.pageErrors, ...cdp.serverErrors];
    if (errors.length) throw new Error(`Live day: ${errors.join(" | ")}`);
    console.log("PASS live day offline (running late, skip, idea placed, reloaded, saved)");
  } finally {
    await restoreClock?.();
    await db.destroy();
  }
}

/**
 * TRIP-13: a trip saved from the dashboard opens with no server, keeps a change across a reload, and the change is
 * saved exactly once when the server is back.
 */
async function runOffline({ cdp, origin, dbUrl, startServer, stopServer }: E2eStack): Promise<void> {
  const db = createDb(dbUrl);
  const offline = (on: boolean) => setOffline(cdp, on);
  try {
    const event = await db
      .selectFrom("plan_items")
      .innerJoin("trips", "trips.id", "plan_items.trip_id")
      .select(["plan_items.id", "plan_items.trip_id", "plan_items.version"])
      .where("trips.title", "like", "Kaua%")
      .where("plan_items.title", "like", "Dinner%")
      .executeTakeFirstOrThrow();
    const saved = () =>
      db.selectFrom("plan_items").select(["outcome", "version"]).where("id", "=", event.id).executeTakeFirstOrThrow();
    const row = `document.querySelector('li[data-hl="${event.id}"]')`;
    const waiting = `${row}?.textContent.includes("Waiting to send")`;

    await cdp.setViewport(1440, 900, false);
    await cdp.goto(`${origin}/`);
    await cdp.waitFor(
      `navigator.serviceWorker.controller && await (await caches.open("${CACHE.private}")).match("/__saved__/trip-${event.trip_id}.json")`,
      60_000,
    );

    await stopServer();
    await offline(true);
    await cdp.loading(() => cdp.click(`a[href="/trips/${event.trip_id}"]`));
    await cdp.waitFor(`document.documentElement.hasAttribute("data-saved-copy") && ${row}`);
    await cdp.click(`[data-menu="${event.id}"]`);
    await cdp.click(`li[data-hl="${event.id}"] [data-outcome="skipped"]`);
    await cdp.waitFor(waiting);
    await cdp.reload();
    await cdp.waitFor(waiting);
    if ((await saved()).outcome !== null) throw new Error("Offline: the change reached a stopped server.");

    await startServer();
    await offline(false);
    await cdp.waitFor(`${row} && !${waiting}`, 45_000);
    const after = await saved();
    if (after.outcome !== "skipped" || after.version !== event.version + 1) {
      throw new Error(`Offline: expected one skip, got ${after.outcome} at version ${after.version}.`);
    }
    console.log("PASS offline (saved from the dashboard, changed, reloaded, saved once)");

    // A browser that refuses storage keeps the change in the tab, says so, and sends it when it can.
    const ideas = async (title: string) =>
      (await db.selectFrom("trip_ideas").select("id").where("title", "=", title).execute()).length;
    const addIdea = async (title: string) => {
      await cdp.type("[data-idea-add-form] input", title);
      await cdp.click("[data-idea-add-submit]");
    };
    const until = async (done: () => Promise<boolean>, what: string) => {
      for (const end = Date.now() + 45_000; !(await done()); await sleep(200))
        if (Date.now() > end) throw new Error(`Offline: ${what}.`);
    };
    const { identifier } = (await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
      source: `IDBFactory.prototype.open = () => { throw new Error("refused"); };`,
    })) as { identifier: string };
    await cdp.goto(`${origin}/trips/${event.trip_id}?view=ideas`);
    await addIdea("Saved without storage");
    await until(async () => (await ideas("Saved without storage")) === 1, "a change made without storage was lost");
    await stopServer();
    await offline(true);
    await addIdea("Kept in the tab");
    await cdp.waitFor(`document.querySelector("[data-unstored]")`);
    await startServer();
    await offline(false);
    await until(async () => (await ideas("Kept in the tab")) === 1, "a change held in the tab was not sent");
    await cdp.send("Page.removeScriptToEvaluateOnNewDocument", { identifier });
    console.log("PASS offline without storage (saved online, held offline, sent)");

    // On a slow line, another person's change arrives without the page loading again over what is being typed.
    await cdp.goto(`${origin}/trips/${event.trip_id}`);
    await cdp.waitFor(row);
    await cdp.click("[data-add-top]");
    await cdp.type("#ev-title", "Typed on a slow line");
    await cdp.eval(`window.__samePage = true`);
    await setOffline(cdp, false, 4500);
    await db.updateTable("plan_items").set({ title: "Dinner moved by Mei" }).where("id", "=", event.id).execute();
    await db
      .updateTable("trips")
      .set((eb) => ({ version: eb("version", "+", 1) }))
      .where("id", "=", event.trip_id)
      .execute();
    await cdp.waitFor(`${row}?.textContent.includes("moved by Mei")`, 45_000);
    const kept = await cdp.eval(`return window.__samePage === true && document.querySelector("#ev-title").value`);
    if (kept !== "Typed on a slow line") throw new Error(`Offline: the slow refresh lost what was typed (${kept}).`);
    await offline(false);
    console.log("PASS slow line (refreshed in place, typed text kept)");

    const errors = [...cdp.pageErrors, ...cdp.serverErrors];
    if (errors.length) throw new Error(`Offline: ${errors.join(" | ")}`);
  } finally {
    await db.destroy();
  }
}

async function runSmoke(): Promise<void> {
  const build = process.argv.includes("--build");
  const stack = await startE2eStack({ build });
  try {
    const db = createDb(stack.dbUrl);
    const event = await db
      .selectFrom("plan_items")
      .select("id")
      .where("trip_id", "=", stack.hawaiiTripId)
      .where("deleted_at", "is", null)
      .orderBy("local_date")
      .orderBy("local_time")
      .limit(1)
      .executeTakeFirstOrThrow();
    const { id: liveTripId } = await db
      .selectFrom("trips")
      .select("id")
      .where("title", "like", "Kaua%")
      .executeTakeFirstOrThrow()
      .finally(() => db.destroy());
    const violations: string[] = [];
    const routes = [
      { name: "Dashboard", path: "/" },
      { name: "Settings", path: "/settings" },
      { name: "NewTrip", path: "/trips/new" },
      { name: "HawaiiItinerary", path: `/trips/${stack.hawaiiTripId}` },
      { name: "HawaiiBookings", path: `/trips/${stack.hawaiiTripId}?view=bookings` },
      { name: "HawaiiIdeas", path: `/trips/${stack.hawaiiTripId}?view=ideas` },
      { name: "HawaiiPrep", path: `/trips/${stack.hawaiiTripId}?view=prep` },
      { name: "HawaiiEvent", path: `/trips/${stack.hawaiiTripId}/items/${event.id}` },
      // The trip under way, which is the one with weather.
      { name: "LiveItinerary", path: `/trips/${liveTripId}` },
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
          for (const found of await stack.cdp.accessibilityViolations()) {
            violations.push(`${theme} ${r.name} @ ${vp.width}px: ${found}`);
          }
        }
      }
      if (violations.length) throw new Error(`Accessibility violations:\n${violations.join("\n")}`);
      console.log(`PASS ${theme} (1440px & 390px across ${routes.length} routes)`);
    }

    if (stack.cdp.consoleErrors.length) throw new Error(`Console errors: ${stack.cdp.consoleErrors.join(" | ")}`);
    if (stack.cdp.pageErrors.length) throw new Error(`Page errors: ${stack.cdp.pageErrors.join(" | ")}`);
    if (stack.cdp.serverErrors.length) throw new Error(`5xx responses: ${stack.cdp.serverErrors.join(" | ")}`);
    console.log(
      "E2E smoke passed: 0 console/page/5xx errors, 0 axe violations, 0px mobile overflow across all 3 themes.",
    );
    // Last, because a browser with no server logs the requests that fail.
    await runWeather(stack);
    await runOpeningHours(stack);
    await runLiveDay(stack);
    await runOffline(stack);
  } catch (err) {
    console.error(`What moved the page before the failure:\n${stack.cdp.navigations.join("\n")}`);
    throw err;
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

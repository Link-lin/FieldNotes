import "server-only";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { Kysely } from "kysely";
import type { OfflineManifest } from "@/shared/offline";
import type { Actor } from "@/server/auth/actor";
import type { DB } from "@/server/core/db/schema";
import { vectorMapConfig } from "@/server/core/env";
import { getDashboard } from "@/server/modules/dashboard/dashboard.service";

/** Trips this close are saved on a device without being opened. */
const SOON_DAYS = 14;
/**
 * Source maps are for debugging, and every browser that runs the worker reads WOFF2. The last part is MapLibre's: its
 * `new URL(variable, import.meta.url)` makes the bundler copy every module of its `dist` folder into the build. The app
 * only ever loads the worker (use-maplibre.ts), so its development builds and its other modules are left out.
 * Matched against a file's name.
 */
export const NOT_SAVED = /\.(?:map|woff)$|^maplibre-gl(?:-dev|-worker-dev|-shared(?:-dev)?)?\.[^./]+\.mjs$/;

async function buildFiles(): Promise<Pick<OfflineManifest, "build" | "assets">> {
  const next = path.join(process.cwd(), ".next");
  const [build, files] = await Promise.all([
    readFile(path.join(next, "BUILD_ID"), "utf8"),
    readdir(path.join(next, "static"), { recursive: true, withFileTypes: true }),
  ]);
  const assets = files
    .filter((f) => f.isFile() && !NOT_SAVED.test(f.name))
    .map((f) => `/_next/static/${path.relative(path.join(next, "static"), path.join(f.parentPath, f.name))}`);
  return { build: build.trim(), assets: assets.sort() };
}

let build: ReturnType<typeof buildFiles> | null = null;

/** TRIP-13: the app's files and the trips to save: those under way or about to start, and those asked for. */
export async function getOfflineManifest(
  db: Kysely<DB>,
  actor: Actor,
  asked: readonly string[],
): Promise<OfflineManifest> {
  build ??= buildFiles();
  build.catch(() => (build = null));
  const [files, { trips }] = await Promise.all([build, getDashboard(db, actor)]);
  const wanted = trips.filter(
    (t) =>
      asked.includes(t.id) ||
      t.status === "ongoing" ||
      (t.status === "upcoming" && t.daysToStart !== null && t.daysToStart <= SOON_DAYS),
  );
  const pins = wanted.length
    ? await db
        .selectFrom("plan_items")
        .select(["trip_id", "latitude", "longitude"])
        .where(
          "trip_id",
          "in",
          wanted.map((t) => t.id),
        )
        .where("deleted_at", "is", null)
        .where("latitude", "is not", null)
        .where("longitude", "is not", null)
        .execute()
    : [];
  return {
    ...files,
    map: vectorMapConfig(),
    // The saved dashboard shows every trip, saved or not.
    dashboardCovers: trips.flatMap((t) => (t.cover ? [t.cover.small] : [])),
    trips: wanted.map((t) => ({
      id: t.id,
      title: t.title,
      startDate: t.startDate,
      points: pins
        .filter((p) => p.trip_id === t.id)
        .map((p) => ({ latitude: Number(p.latitude), longitude: Number(p.longitude) })),
      covers: t.cover ? [t.cover.full, t.cover.small] : [],
    })),
  };
}

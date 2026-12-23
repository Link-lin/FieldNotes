import { Migrator, type Kysely, type Migration, type MigrationProvider } from "kysely";
import * as m0001 from "./migrations/0001_initial";
import * as m0002 from "./migrations/0002_import_v1_limits";
import * as m0003 from "./migrations/0003_usage_counts";
import * as m0004 from "./migrations/0004_member_roles";
import * as m0005 from "./migrations/0005_creator_may_leave";
import * as m0006 from "./migrations/0006_accounts_without_email";
import * as m0007 from "./migrations/0007_link_invitations";
import * as m0008 from "./migrations/0008_ai_connector";
import * as m0009 from "./migrations/0009_item_review";
import * as m0010 from "./migrations/0010_auto_pins";
import * as m0011 from "./migrations/0011_person_edited";
import * as m0012 from "./migrations/0012_item_copies";
import * as m0013 from "./migrations/0013_trip_covers";
import * as m0014 from "./migrations/0014_user_theme";
import * as m0015 from "./migrations/0015_ai_chat";
import * as m0016 from "./migrations/0016_gmail_connections";
import * as m0017 from "./migrations/0017_trip_day_notes";
import * as m0018 from "./migrations/0018_trip_prep";
import * as m0019 from "./migrations/0019_idea_stars";
import * as m0020 from "./migrations/0020_ai_background_runs";
import * as m0021 from "./migrations/0021_draft_ai_runs";
import * as m0022 from "./migrations/0022_trip_fx_rates";
import * as m0023 from "./migrations/0023_trip_expenses";
import * as m0024 from "./migrations/0024_item_outcome";
import * as m0025 from "./migrations/0025_device_ids";
import * as m0026 from "./migrations/0026_place_hours";

/** Migrations are listed explicitly so every runtime (tsx, tests) sees the same set. */
const migrations: Record<string, Migration> = {
  "0001_initial": m0001,
  "0002_import_v1_limits": m0002,
  "0003_usage_counts": m0003,
  "0004_member_roles": m0004,
  "0005_creator_may_leave": m0005,
  "0006_accounts_without_email": m0006,
  "0007_link_invitations": m0007,
  "0008_ai_connector": m0008,
  "0009_item_review": m0009,
  "0010_auto_pins": m0010,
  "0011_person_edited": m0011,
  "0012_item_copies": m0012,
  "0013_trip_covers": m0013,
  "0014_user_theme": m0014,
  "0015_ai_chat": m0015,
  "0016_gmail_connections": m0016,
  "0017_trip_day_notes": m0017,
  "0018_trip_prep": m0018,
  "0019_idea_stars": m0019,
  "0020_ai_background_runs": m0020,
  "0021_draft_ai_runs": m0021,
  "0022_trip_fx_rates": m0022,
  "0023_trip_expenses": m0023,
  "0024_item_outcome": m0024,
  "0025_device_ids": m0025,
  "0026_place_hours": m0026,
};

const provider: MigrationProvider = { getMigrations: async () => migrations };

export async function migrateToLatest(db: Kysely<unknown>): Promise<string[]> {
  const migrator = new Migrator({ db, provider });
  const { error, results } = await migrator.migrateToLatest();
  const applied = (results ?? []).filter((r) => r.status === "Success").map((r) => r.migrationName);
  const failed = (results ?? []).find((r) => r.status === "Error");
  if (error || failed)
    throw error instanceof Error ? error : new Error(`Migration failed: ${failed?.migrationName ?? "unknown"}`);
  return applied;
}

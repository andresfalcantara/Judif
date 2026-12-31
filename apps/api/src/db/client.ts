import { createClient, type Client } from "@libsql/client";
import { drizzle, type LibSQLDatabase } from "drizzle-orm/libsql";
import { eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import {
  DEFAULT_MODELS_BY_PROVIDER,
  DEFAULT_PRESET_RULES,
  normalizeDomain,
} from "@judif/shared";
import * as schema from "./schema.js";

export type JudifDb = LibSQLDatabase<typeof schema>;

export interface DatabaseContext {
  client: Client;
  db: JudifDb;
}

const BOOTSTRAP_STATEMENTS = [
  `PRAGMA foreign_keys = ON;`,
  `CREATE TABLE IF NOT EXISTS app_settings (
    id TEXT PRIMARY KEY,
    active_provider TEXT NOT NULL,
    fast_model TEXT NOT NULL,
    judge_model TEXT NOT NULL,
    default_intensity TEXT NOT NULL,
    judge_tone TEXT NOT NULL,
    share_activity_with_judge INTEGER NOT NULL,
    unprotected_browser_guard INTEGER NOT NULL,
    launch_at_login INTEGER NOT NULL,
    theme TEXT NOT NULL,
    google_api_key TEXT,
    anthropic_api_key TEXT,
    openai_api_key TEXT,
    updated_at TEXT NOT NULL
  );`,
  `CREATE TABLE IF NOT EXISTS block_profiles (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    is_default INTEGER NOT NULL,
    created_at TEXT NOT NULL
  );`,
  `CREATE TABLE IF NOT EXISTS block_rules (
    id TEXT PRIMARY KEY,
    profile_id TEXT NOT NULL REFERENCES block_profiles(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    pattern TEXT NOT NULL,
    category TEXT NOT NULL,
    is_enabled INTEGER NOT NULL,
    note TEXT,
    created_at TEXT NOT NULL
  );`,
  `CREATE TABLE IF NOT EXISTS journeys (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    mode TEXT NOT NULL,
    status TEXT NOT NULL,
    intensity TEXT NOT NULL,
    require_verdict_to_unlock INTEGER NOT NULL,
    block_profile_id TEXT NOT NULL REFERENCES block_profiles(id),
    scheduled_start TEXT NOT NULL,
    scheduled_end TEXT NOT NULL,
    actual_start TEXT,
    actual_end TEXT,
    discipline_score INTEGER,
    final_verdict_json TEXT,
    created_at TEXT NOT NULL
  );`,
  `CREATE TABLE IF NOT EXISTS journey_milestones (
    id TEXT PRIMARY KEY,
    journey_id TEXT NOT NULL REFERENCES journeys(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    is_completed INTEGER NOT NULL,
    sort_order INTEGER NOT NULL,
    carried_over_from_id TEXT,
    completed_at TEXT
  );`,
  `CREATE TABLE IF NOT EXISTS courtroom_messages (
    id TEXT PRIMARY KEY,
    journey_id TEXT NOT NULL REFERENCES journeys(id) ON DELETE CASCADE,
    role TEXT NOT NULL,
    petition_type TEXT NOT NULL,
    content TEXT NOT NULL,
    attachments_json TEXT NOT NULL,
    activity_snapshot_json TEXT,
    verdict_card_json TEXT,
    lease_id TEXT,
    created_at TEXT NOT NULL
  );`,
  `CREATE TABLE IF NOT EXISTS leases (
    id TEXT PRIMARY KEY,
    journey_id TEXT NOT NULL REFERENCES journeys(id) ON DELETE CASCADE,
    type TEXT NOT NULL,
    status TEXT NOT NULL,
    allowed_domains_json TEXT NOT NULL,
    allowed_apps_json TEXT NOT NULL,
    allowed_topic_scope TEXT,
    block_shorts INTEGER NOT NULL,
    hide_recommendation_feeds INTEGER NOT NULL,
    duration_minutes INTEGER NOT NULL,
    granted_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    revoked_reason TEXT,
    violation_strikes INTEGER NOT NULL,
    max_strikes INTEGER NOT NULL
  );`,
  `CREATE TABLE IF NOT EXISTS lease_audit_events (
    id TEXT PRIMARY KEY,
    lease_id TEXT NOT NULL REFERENCES leases(id) ON DELETE CASCADE,
    cache_key TEXT NOT NULL,
    url TEXT NOT NULL,
    page_title TEXT NOT NULL,
    channel_or_meta TEXT NOT NULL,
    allowed INTEGER NOT NULL,
    reason TEXT NOT NULL,
    checked_at TEXT NOT NULL
  );`,
  `CREATE INDEX IF NOT EXISTS idx_lease_audit_cache ON lease_audit_events(lease_id, cache_key);`,
  `CREATE TABLE IF NOT EXISTS activity_logs (
    id TEXT PRIMARY KEY,
    journey_id TEXT NOT NULL REFERENCES journeys(id) ON DELETE CASCADE,
    app_name TEXT NOT NULL,
    window_title TEXT NOT NULL,
    seconds INTEGER NOT NULL,
    is_idle INTEGER NOT NULL,
    recorded_at TEXT NOT NULL
  );`,
  `CREATE TABLE IF NOT EXISTS ironclad_challenges (
    id TEXT PRIMARY KEY,
    journey_id TEXT NOT NULL REFERENCES journeys(id) ON DELETE CASCADE,
    unlocks_at TEXT NOT NULL,
    passage_to_type TEXT NOT NULL,
    consumed INTEGER NOT NULL,
    created_at TEXT NOT NULL
  );`,
];

export async function createDatabase(dbUrlOrPath = ".judif-data/judif.db"): Promise<DatabaseContext> {
  let url: string;
  if (
    dbUrlOrPath === ":memory:" ||
    dbUrlOrPath.startsWith("file:") ||
    dbUrlOrPath.startsWith("libsql:") ||
    dbUrlOrPath.startsWith("https:")
  ) {
    url = dbUrlOrPath;
  } else {
    const fullPath = resolve(dbUrlOrPath);
    mkdirSync(dirname(fullPath), { recursive: true });
    url = `file:${fullPath}`;
  }

  const client = createClient({ url });
  const db = drizzle(client, { schema });

  for (const sql of BOOTSTRAP_STATEMENTS) {
    await client.execute(sql);
  }

  await seedDefaults(db);
  return { client, db };
}

async function seedDefaults(db: JudifDb): Promise<void> {
  const now = new Date().toISOString();

  const existingSettings = await db
    .select()
    .from(schema.appSettingsTable)
    .where(eq(schema.appSettingsTable.id, "default"))
    .limit(1);

  if (existingSettings.length === 0) {
    const defaults = DEFAULT_MODELS_BY_PROVIDER.google;
    await db.insert(schema.appSettingsTable).values({
      id: "default",
      activeProvider: "google",
      fastModel: defaults.fastModel,
      judgeModel: defaults.judgeModel,
      defaultIntensity: "balanced",
      judgeTone: "stoic_mentor",
      shareActivityWithJudge: true,
      unprotectedBrowserGuard: true,
      launchAtLogin: true,
      theme: "dark",
      googleApiKey: process.env.GOOGLE_GENERATIVE_AI_API_KEY ?? null,
      anthropicApiKey: process.env.ANTHROPIC_API_KEY ?? null,
      openaiApiKey: process.env.OPENAI_API_KEY ?? null,
      updatedAt: now,
    });
  }

  const existingProfiles = await db
    .select()
    .from(schema.blockProfilesTable)
    .limit(1);

  if (existingProfiles.length === 0) {
    const defaultProfileId = "default-focus-profile";
    await db.insert(schema.blockProfilesTable).values({
      id: defaultProfileId,
      name: "Deep Focus Standard",
      isDefault: true,
      createdAt: now,
    });

    const rulesToInsert = DEFAULT_PRESET_RULES.map((seed) => ({
      id: randomUUID(),
      profileId: defaultProfileId,
      kind: seed.kind,
      pattern:
        seed.kind === "domain" || (seed.kind === "allowance" && seed.pattern.includes(".") && !seed.pattern.toLowerCase().endsWith(".exe"))
          ? normalizeDomain(seed.pattern)
          : seed.pattern.trim(),
      category: seed.category,
      isEnabled: seed.isEnabled,
      note: seed.note ?? null,
      createdAt: now,
    }));

    if (rulesToInsert.length > 0) {
      await db.insert(schema.blockRulesTable).values(rulesToInsert);
    }
  }
}

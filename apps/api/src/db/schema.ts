import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const appSettingsTable = sqliteTable("app_settings", {
  id: text("id").primaryKey(),
  activeProvider: text("active_provider").notNull(),
  fastModel: text("fast_model").notNull(),
  judgeModel: text("judge_model").notNull(),
  defaultIntensity: text("default_intensity").notNull(),
  judgeTone: text("judge_tone").notNull(),
  shareActivityWithJudge: integer("share_activity_with_judge", { mode: "boolean" }).notNull(),
  unprotectedBrowserGuard: integer("unprotected_browser_guard", { mode: "boolean" }).notNull(),
  launchAtLogin: integer("launch_at_login", { mode: "boolean" }).notNull(),
  theme: text("theme").notNull(),
  googleApiKey: text("google_api_key"),
  anthropicApiKey: text("anthropic_api_key"),
  openaiApiKey: text("openai_api_key"),
  updatedAt: text("updated_at").notNull(),
});

export const blockProfilesTable = sqliteTable("block_profiles", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  isDefault: integer("is_default", { mode: "boolean" }).notNull(),
  createdAt: text("created_at").notNull(),
});

export const blockRulesTable = sqliteTable("block_rules", {
  id: text("id").primaryKey(),
  profileId: text("profile_id")
    .notNull()
    .references(() => blockProfilesTable.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(),
  pattern: text("pattern").notNull(),
  category: text("category").notNull(),
  isEnabled: integer("is_enabled", { mode: "boolean" }).notNull(),
  note: text("note"),
  createdAt: text("created_at").notNull(),
});

export const journeysTable = sqliteTable("journeys", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  description: text("description").notNull(),
  mode: text("mode").notNull(),
  status: text("status").notNull(),
  intensity: text("intensity").notNull(),
  requireVerdictToUnlock: integer("require_verdict_to_unlock", { mode: "boolean" }).notNull(),
  blockProfileId: text("block_profile_id")
    .notNull()
    .references(() => blockProfilesTable.id),
  scheduledStart: text("scheduled_start").notNull(),
  scheduledEnd: text("scheduled_end").notNull(),
  actualStart: text("actual_start"),
  actualEnd: text("actual_end"),
  disciplineScore: integer("discipline_score"),
  finalVerdictJson: text("final_verdict_json"),
  createdAt: text("created_at").notNull(),
});

export const journeyMilestonesTable = sqliteTable("journey_milestones", {
  id: text("id").primaryKey(),
  journeyId: text("journey_id")
    .notNull()
    .references(() => journeysTable.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  isCompleted: integer("is_completed", { mode: "boolean" }).notNull(),
  sortOrder: integer("sort_order").notNull(),
  carriedOverFromId: text("carried_over_from_id"),
  completedAt: text("completed_at"),
});

export const courtroomMessagesTable = sqliteTable("courtroom_messages", {
  id: text("id").primaryKey(),
  journeyId: text("journey_id")
    .notNull()
    .references(() => journeysTable.id, { onDelete: "cascade" }),
  role: text("role").notNull(),
  petitionType: text("petition_type").notNull(),
  content: text("content").notNull(),
  attachmentsJson: text("attachments_json").notNull(),
  activitySnapshotJson: text("activity_snapshot_json"),
  verdictCardJson: text("verdict_card_json"),
  leaseId: text("lease_id"),
  createdAt: text("created_at").notNull(),
});

export const leasesTable = sqliteTable("leases", {
  id: text("id").primaryKey(),
  journeyId: text("journey_id")
    .notNull()
    .references(() => journeysTable.id, { onDelete: "cascade" }),
  type: text("type").notNull(),
  status: text("status").notNull(),
  allowedDomainsJson: text("allowed_domains_json").notNull(),
  allowedAppsJson: text("allowed_apps_json").notNull(),
  allowedTopicScope: text("allowed_topic_scope"),
  blockShorts: integer("block_shorts", { mode: "boolean" }).notNull(),
  hideRecommendationFeeds: integer("hide_recommendation_feeds", { mode: "boolean" }).notNull(),
  durationMinutes: integer("duration_minutes").notNull(),
  grantedAt: text("granted_at").notNull(),
  expiresAt: text("expires_at").notNull(),
  revokedReason: text("revoked_reason"),
  violationStrikes: integer("violation_strikes").notNull(),
  maxStrikes: integer("max_strikes").notNull(),
});

export const leaseAuditEventsTable = sqliteTable("lease_audit_events", {
  id: text("id").primaryKey(),
  leaseId: text("lease_id")
    .notNull()
    .references(() => leasesTable.id, { onDelete: "cascade" }),
  cacheKey: text("cache_key").notNull(),
  url: text("url").notNull(),
  pageTitle: text("page_title").notNull(),
  channelOrMeta: text("channel_or_meta").notNull(),
  allowed: integer("allowed", { mode: "boolean" }).notNull(),
  reason: text("reason").notNull(),
  checkedAt: text("checked_at").notNull(),
});

export const activityLogsTable = sqliteTable("activity_logs", {
  id: text("id").primaryKey(),
  journeyId: text("journey_id")
    .notNull()
    .references(() => journeysTable.id, { onDelete: "cascade" }),
  appName: text("app_name").notNull(),
  windowTitle: text("window_title").notNull(),
  seconds: integer("seconds").notNull(),
  isIdle: integer("is_idle", { mode: "boolean" }).notNull(),
  recordedAt: text("recorded_at").notNull(),
});

export const ironcladChallengesTable = sqliteTable("ironclad_challenges", {
  id: text("id").primaryKey(),
  journeyId: text("journey_id")
    .notNull()
    .references(() => journeysTable.id, { onDelete: "cascade" }),
  unlocksAt: text("unlocks_at").notNull(),
  passageToType: text("passage_to_type").notNull(),
  consumed: integer("consumed", { mode: "boolean" }).notNull(),
  createdAt: text("created_at").notNull(),
});

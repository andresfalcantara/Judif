import type {
  AIProvider,
  ActivitySnapshot,
  Attachment,
  BlockCategory,
  BlockProfile,
  BlockRule,
  BlockRuleKind,
  CourtroomMessage,
  CourtroomRole,
  FinalVerdictSummary,
  Journey,
  JourneyMilestone,
  JourneyMode,
  JourneyStatus,
  JudgeIntensity,
  JudgeTone,
  Lease,
  LeaseStatus,
  LeaseType,
  PetitionType,
  SettingsResponse,
  VerdictCard,
} from "@judif/shared";
import type {
  appSettingsTable,
  blockProfilesTable,
  blockRulesTable,
  courtroomMessagesTable,
  journeyMilestonesTable,
  journeysTable,
  leasesTable,
} from "../db/schema.js";

export function maskApiKey(key: string | null | undefined): string | null {
  if (!key || !key.trim()) return null;
  const clean = key.trim();
  if (clean.length <= 8) return "••••••••";
  return `${clean.slice(0, 4)}••••${clean.slice(-4)}`;
}

export function mapSettingsRow(
  row: typeof appSettingsTable.$inferSelect
): SettingsResponse {
  return {
    activeProvider: row.activeProvider as AIProvider,
    fastModel: row.fastModel,
    judgeModel: row.judgeModel,
    defaultIntensity: row.defaultIntensity as JudgeIntensity,
    judgeTone: row.judgeTone as JudgeTone,
    shareActivityWithJudge: row.shareActivityWithJudge,
    unprotectedBrowserGuard: row.unprotectedBrowserGuard,
    launchAtLogin: row.launchAtLogin,
    theme: row.theme as "dark" | "light",
    apiKeysConfigured: {
      google: Boolean(row.googleApiKey?.trim()),
      anthropic: Boolean(row.anthropicApiKey?.trim()),
      openai: Boolean(row.openaiApiKey?.trim()),
    },
    maskedApiKeys: {
      google: maskApiKey(row.googleApiKey),
      anthropic: maskApiKey(row.anthropicApiKey),
      openai: maskApiKey(row.openaiApiKey),
    },
    updatedAt: row.updatedAt,
  };
}

export function mapBlockRuleRow(
  row: typeof blockRulesTable.$inferSelect
): BlockRule {
  return {
    id: row.id,
    profileId: row.profileId,
    kind: row.kind as BlockRuleKind,
    pattern: row.pattern,
    category: row.category as BlockCategory,
    isEnabled: row.isEnabled,
    note: row.note ?? null,
    createdAt: row.createdAt,
  };
}

export function mapBlockProfileRow(
  row: typeof blockProfilesTable.$inferSelect,
  rules?: BlockRule[]
): BlockProfile {
  return {
    id: row.id,
    name: row.name,
    isDefault: row.isDefault,
    createdAt: row.createdAt,
    rules,
  };
}

export function mapMilestoneRow(
  row: typeof journeyMilestonesTable.$inferSelect
): JourneyMilestone {
  return {
    id: row.id,
    journeyId: row.journeyId,
    title: row.title,
    isCompleted: row.isCompleted,
    sortOrder: row.sortOrder,
    carriedOverFromId: row.carriedOverFromId ?? null,
    completedAt: row.completedAt ?? null,
  };
}

export function mapJourneyRow(
  row: typeof journeysTable.$inferSelect,
  milestones: JourneyMilestone[] = []
): Journey {
  let finalVerdict: FinalVerdictSummary | null = null;
  if (row.finalVerdictJson) {
    try {
      finalVerdict = JSON.parse(row.finalVerdictJson) as FinalVerdictSummary;
    } catch {
      finalVerdict = null;
    }
  }

  return {
    id: row.id,
    title: row.title,
    description: row.description,
    mode: row.mode as JourneyMode,
    status: row.status as JourneyStatus,
    intensity: row.intensity as JudgeIntensity,
    requireVerdictToUnlock: row.requireVerdictToUnlock,
    blockProfileId: row.blockProfileId,
    scheduledStart: row.scheduledStart,
    scheduledEnd: row.scheduledEnd,
    actualStart: row.actualStart ?? null,
    actualEnd: row.actualEnd ?? null,
    disciplineScore: row.disciplineScore ?? null,
    finalVerdict,
    createdAt: row.createdAt,
    milestones: [...milestones].sort((a, b) => a.sortOrder - b.sortOrder),
  };
}

export function mapCourtroomMessageRow(
  row: typeof courtroomMessagesTable.$inferSelect
): CourtroomMessage {
  let attachments: Attachment[] = [];
  let activitySnapshot: ActivitySnapshot | null = null;
  let verdictCard: VerdictCard | null = null;

  try {
    attachments = JSON.parse(row.attachmentsJson) as Attachment[];
  } catch {
    attachments = [];
  }
  if (row.activitySnapshotJson) {
    try {
      activitySnapshot = JSON.parse(row.activitySnapshotJson) as ActivitySnapshot;
    } catch {
      activitySnapshot = null;
    }
  }
  if (row.verdictCardJson) {
    try {
      verdictCard = JSON.parse(row.verdictCardJson) as VerdictCard;
    } catch {
      verdictCard = null;
    }
  }

  return {
    id: row.id,
    journeyId: row.journeyId,
    role: row.role as CourtroomRole,
    petitionType: row.petitionType as PetitionType,
    content: row.content,
    attachments,
    activitySnapshot,
    verdictCard,
    leaseId: row.leaseId ?? null,
    createdAt: row.createdAt,
  };
}

export function mapLeaseRow(row: typeof leasesTable.$inferSelect): Lease {
  let allowedDomains: string[] = [];
  let allowedApps: string[] = [];
  try {
    allowedDomains = JSON.parse(row.allowedDomainsJson) as string[];
  } catch {
    allowedDomains = [];
  }
  try {
    allowedApps = JSON.parse(row.allowedAppsJson) as string[];
  } catch {
    allowedApps = [];
  }

  return {
    id: row.id,
    journeyId: row.journeyId,
    type: row.type as LeaseType,
    status: row.status as LeaseStatus,
    allowedDomains,
    allowedApps,
    allowedTopicScope: row.allowedTopicScope ?? null,
    blockShorts: row.blockShorts,
    hideRecommendationFeeds: row.hideRecommendationFeeds,
    durationMinutes: row.durationMinutes,
    grantedAt: row.grantedAt,
    expiresAt: row.expiresAt,
    revokedReason: row.revokedReason ?? null,
    violationStrikes: row.violationStrikes,
    maxStrikes: row.maxStrikes,
  };
}

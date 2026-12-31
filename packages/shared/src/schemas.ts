import { z } from "zod";
import {
  AIProviderSchema,
  BlockCategorySchema,
  BlockRuleKindSchema,
  CourtroomRoleSchema,
  JourneyModeSchema,
  JourneyStatusSchema,
  JudgeIntensitySchema,
  JudgeToneSchema,
  LeaseStatusSchema,
  LeaseTypeSchema,
  PetitionTypeSchema,
  RulingOutcomeSchema,
} from "./enums.js";

// ==========================================
// 1. Settings & AI Configuration
// ==========================================
export const SettingsResponseSchema = z.object({
  activeProvider: AIProviderSchema,
  fastModel: z.string().min(1),
  judgeModel: z.string().min(1),
  defaultIntensity: JudgeIntensitySchema,
  judgeTone: JudgeToneSchema,
  shareActivityWithJudge: z.boolean(),
  unprotectedBrowserGuard: z.boolean(),
  launchAtLogin: z.boolean(),
  theme: z.enum(["dark", "light"]),
  apiKeysConfigured: z.object({
    google: z.boolean(),
    anthropic: z.boolean(),
    openai: z.boolean(),
  }),
  maskedApiKeys: z.object({
    google: z.string().nullable(),
    anthropic: z.string().nullable(),
    openai: z.string().nullable(),
  }),
  updatedAt: z.string(),
});
export type SettingsResponse = z.infer<typeof SettingsResponseSchema>;

export const SettingsUpdateSchema = z.object({
  activeProvider: AIProviderSchema.optional(),
  fastModel: z.string().min(1).optional(),
  judgeModel: z.string().min(1).optional(),
  defaultIntensity: JudgeIntensitySchema.optional(),
  judgeTone: JudgeToneSchema.optional(),
  shareActivityWithJudge: z.boolean().optional(),
  unprotectedBrowserGuard: z.boolean().optional(),
  launchAtLogin: z.boolean().optional(),
  theme: z.enum(["dark", "light"]).optional(),
  apiKeys: z
    .object({
      google: z.string().optional(),
      anthropic: z.string().optional(),
      openai: z.string().optional(),
    })
    .optional(),
});
export type SettingsUpdate = z.infer<typeof SettingsUpdateSchema>;

export const TestAIConnectionRequestSchema = z.object({
  provider: AIProviderSchema.optional(),
  apiKey: z.string().optional(),
  model: z.string().optional(),
});
export type TestAIConnectionRequest = z.infer<typeof TestAIConnectionRequestSchema>;

export const TestAIConnectionResponseSchema = z.object({
  ok: z.boolean(),
  provider: AIProviderSchema,
  model: z.string(),
  latencyMs: z.number(),
  judgeGreeting: z.string().optional(),
  error: z.string().optional(),
});
export type TestAIConnectionResponse = z.infer<typeof TestAIConnectionResponseSchema>;

// ==========================================
// 2. Block Profiles & Rules
// ==========================================
export const BlockRuleSchema = z.object({
  id: z.string(),
  profileId: z.string(),
  kind: BlockRuleKindSchema,
  pattern: z.string().min(1),
  category: BlockCategorySchema,
  isEnabled: z.boolean(),
  note: z.string().nullable(),
  createdAt: z.string(),
});
export type BlockRule = z.infer<typeof BlockRuleSchema>;

export const BlockRuleCreateSchema = z.object({
  profileId: z.string().optional(),
  kind: BlockRuleKindSchema,
  pattern: z.string().min(1),
  category: BlockCategorySchema.default("custom"),
  isEnabled: z.boolean().default(true),
  note: z.string().nullable().optional(),
});
export type BlockRuleCreate = z.infer<typeof BlockRuleCreateSchema>;

export const BlockRuleUpdateSchema = z.object({
  pattern: z.string().min(1).optional(),
  category: BlockCategorySchema.optional(),
  isEnabled: z.boolean().optional(),
  note: z.string().nullable().optional(),
});
export type BlockRuleUpdate = z.infer<typeof BlockRuleUpdateSchema>;

export const BlockProfileSchema = z.object({
  id: z.string(),
  name: z.string().min(1),
  isDefault: z.boolean(),
  createdAt: z.string(),
  rules: z.array(BlockRuleSchema).optional(),
});
export type BlockProfile = z.infer<typeof BlockProfileSchema>;

export const BlockProfileCreateSchema = z.object({
  name: z.string().min(1).max(80),
  copyFromDefault: z.boolean().default(true),
});
export type BlockProfileCreate = z.infer<typeof BlockProfileCreateSchema>;

// ==========================================
// 3. Journeys & Milestones
// ==========================================
export const JourneyMilestoneSchema = z.object({
  id: z.string(),
  journeyId: z.string(),
  title: z.string().min(1),
  isCompleted: z.boolean(),
  sortOrder: z.number().int(),
  carriedOverFromId: z.string().nullable(),
  completedAt: z.string().nullable(),
});
export type JourneyMilestone = z.infer<typeof JourneyMilestoneSchema>;

export const MilestoneInputSchema = z.object({
  title: z.string().min(1).max(240),
  carriedOverFromId: z.string().nullable().optional(),
});
export type MilestoneInput = z.infer<typeof MilestoneInputSchema>;

export const JourneyCreateSchema = z.object({
  title: z.string().min(3).max(160),
  description: z.string().max(2000).default(""),
  mode: JourneyModeSchema,
  intensity: JudgeIntensitySchema.optional(),
  requireVerdictToUnlock: z.boolean().optional(),
  blockProfileId: z.string().optional(),
  durationMinutes: z.number().int().min(5).max(1440).optional(),
  scheduledStart: z.string().datetime().optional(),
  scheduledEnd: z.string().datetime().optional(),
  milestones: z.array(MilestoneInputSchema).default([]),
});
export type JourneyCreate = z.infer<typeof JourneyCreateSchema>;

export const FinalVerdictSummarySchema = z.object({
  verdictTitle: z.enum(["acquitted", "partial_completion", "procrastination_guilty"]),
  disciplineScore: z.number().int().min(0).max(100),
  summary: z.string(),
  strengths: z.array(z.string()),
  improvements: z.array(z.string()),
  recommendedCarryoverMilestones: z.array(z.string()),
  unlocked: z.boolean(),
});
export type FinalVerdictSummary = z.infer<typeof FinalVerdictSummarySchema>;

export const JourneySchema = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string(),
  mode: JourneyModeSchema,
  status: JourneyStatusSchema,
  intensity: JudgeIntensitySchema,
  requireVerdictToUnlock: z.boolean(),
  blockProfileId: z.string(),
  scheduledStart: z.string(),
  scheduledEnd: z.string(),
  actualStart: z.string().nullable(),
  actualEnd: z.string().nullable(),
  disciplineScore: z.number().int().nullable(),
  finalVerdict: FinalVerdictSummarySchema.nullable(),
  createdAt: z.string(),
  milestones: z.array(JourneyMilestoneSchema).default([]),
});
export type Journey = z.infer<typeof JourneySchema>;

// ==========================================
// 4. Multimodal Attachments, Activity & Courtroom
// ==========================================
export const AttachmentSchema = z.object({
  id: z.string(),
  kind: z.enum(["image", "text_snippet"]),
  name: z.string().max(160),
  mimeType: z.string().max(100),
  content: z.string(),
});
export type Attachment = z.infer<typeof AttachmentSchema>;

export const AppUsageEntrySchema = z.object({
  appName: z.string(),
  windowTitleSample: z.string().default(""),
  seconds: z.number().int().nonnegative(),
});
export type AppUsageEntry = z.infer<typeof AppUsageEntrySchema>;

export const ActivitySnapshotSchema = z.object({
  windowStart: z.string(),
  windowEnd: z.string(),
  activeWorkSeconds: z.number().int().nonnegative(),
  idleSeconds: z.number().int().nonnegative(),
  topApps: z.array(AppUsageEntrySchema),
});
export type ActivitySnapshot = z.infer<typeof ActivitySnapshotSchema>;

export const GrantedLeaseSpecSchema = z.object({
  type: LeaseTypeSchema,
  durationMinutes: z.number().int().min(1).max(180),
  allowedDomains: z.array(z.string()).default([]),
  allowedApps: z.array(z.string()).default([]),
  allowedTopicScope: z.string().nullable().default(null),
  blockShorts: z.boolean().default(true),
  hideRecommendationFeeds: z.boolean().default(true),
  maxStrikes: z.number().int().min(1).max(5).default(2),
});
export type GrantedLeaseSpec = z.infer<typeof GrantedLeaseSpecSchema>;

export const VerdictCardSchema = z.object({
  outcome: RulingOutcomeSchema,
  score: z.number().int().min(0).max(100),
  headline: z.string(),
  reasoning: z.string(),
  followUpQuestions: z.array(z.string()).default([]),
  grantedLease: GrantedLeaseSpecSchema.nullable().default(null),
  allowEmergencyExit: z.boolean().default(false),
  finalVerdict: FinalVerdictSummarySchema.nullable().default(null),
});
export type VerdictCard = z.infer<typeof VerdictCardSchema>;

export const CourtroomPetitionRequestSchema = z.object({
  petitionType: PetitionTypeSchema,
  message: z.string().min(2).max(8000),
  attachments: z.array(AttachmentSchema).max(5).default([]),
  completedMilestoneIds: z.array(z.string()).default([]),
  requestedMinutes: z.number().int().min(1).max(180).optional(),
  requestedTargets: z.array(z.string()).default([]),
  activitySnapshot: ActivitySnapshotSchema.optional(),
});
export type CourtroomPetitionRequest = z.infer<typeof CourtroomPetitionRequestSchema>;

export const CourtroomMessageSchema = z.object({
  id: z.string(),
  journeyId: z.string(),
  role: CourtroomRoleSchema,
  petitionType: PetitionTypeSchema,
  content: z.string(),
  attachments: z.array(AttachmentSchema),
  activitySnapshot: ActivitySnapshotSchema.nullable(),
  verdictCard: VerdictCardSchema.nullable(),
  leaseId: z.string().nullable(),
  createdAt: z.string(),
});
export type CourtroomMessage = z.infer<typeof CourtroomMessageSchema>;

// ==========================================
// 5. Leases & Fast Tab/Video Audits
// ==========================================
export const LeaseSchema = z.object({
  id: z.string(),
  journeyId: z.string(),
  type: LeaseTypeSchema,
  status: LeaseStatusSchema,
  allowedDomains: z.array(z.string()),
  allowedApps: z.array(z.string()),
  allowedTopicScope: z.string().nullable(),
  blockShorts: z.boolean(),
  hideRecommendationFeeds: z.boolean(),
  durationMinutes: z.number().int(),
  grantedAt: z.string(),
  expiresAt: z.string(),
  revokedReason: z.string().nullable(),
  violationStrikes: z.number().int(),
  maxStrikes: z.number().int(),
});
export type Lease = z.infer<typeof LeaseSchema>;

export const PageAuditRequestSchema = z.object({
  url: z.string().url(),
  domain: z.string().min(1),
  pageTitle: z.string().default(""),
  videoTitle: z.string().optional(),
  channelName: z.string().optional(),
  isShorts: z.boolean().default(false),
});
export type PageAuditRequest = z.infer<typeof PageAuditRequestSchema>;

export const PageAuditResponseSchema = z.object({
  allowed: z.boolean(),
  action: z.enum([
    "allow",
    "block_no_active_lease",
    "block_shorts_forbidden",
    "objection_scope_violation",
  ]),
  reason: z.string(),
  matchedLeaseId: z.string().nullable(),
  hideRecommendationFeeds: z.boolean(),
  remainingSeconds: z.number().int().nullable(),
  violationStrikes: z.number().int().nullable(),
  maxStrikes: z.number().int().nullable(),
  cached: z.boolean().default(false),
});
export type PageAuditResponse = z.infer<typeof PageAuditResponseSchema>;

// ==========================================
// 6. Early Exit, Failsafe, Heartbeat & Enforcement State
// ==========================================
export const IroncladFailsafeChallengeSchema = z.object({
  challengeId: z.string(),
  journeyId: z.string(),
  unlocksAt: z.string(),
  waitSeconds: z.number().int(),
  passageToType: z.string(),
});
export type IroncladFailsafeChallenge = z.infer<typeof IroncladFailsafeChallengeSchema>;

export const IroncladFailsafeVerifySchema = z.object({
  challengeId: z.string(),
  typedPassage: z.string(),
  devUnlockToken: z.string().optional(),
});
export type IroncladFailsafeVerify = z.infer<typeof IroncladFailsafeVerifySchema>;

export const ExtensionHeartbeatRequestSchema = z.object({
  browserName: z.string().default("Chromium"),
  extensionVersion: z.string().default("0.1.0"),
  incognitoAllowed: z.boolean().default(false),
  activeTabUrl: z.string().optional(),
  activeTabTitle: z.string().optional(),
});
export type ExtensionHeartbeatRequest = z.infer<typeof ExtensionHeartbeatRequestSchema>;

export const ActivityTelemetryBatchSchema = z.object({
  journeyId: z.string(),
  entries: z.array(
    z.object({
      appName: z.string(),
      windowTitle: z.string().default(""),
      seconds: z.number().int().min(1).max(86400),
      isIdle: z.boolean().default(false),
    })
  ),
});
export type ActivityTelemetryBatch = z.infer<typeof ActivityTelemetryBatchSchema>;

export const EnforcementStateSchema = z.object({
  isBlockingActive: z.boolean(),
  activeJourney: JourneySchema.nullable(),
  upcomingJourney: JourneySchema.nullable(),
  activeLeases: z.array(LeaseSchema),
  effectiveBlockedDomains: z.array(z.string()),
  effectiveBlockedApps: z.array(z.string()),
  standingAllowedDomains: z.array(z.string()),
  standingAllowedApps: z.array(z.string()),
  extensionConnected: z.boolean(),
  lastExtensionHeartbeatAt: z.string().nullable(),
  unprotectedBrowserGuard: z.boolean(),
  serverTime: z.string(),
});
export type EnforcementState = z.infer<typeof EnforcementStateSchema>;

export const DisciplineAnalyticsSchema = z.object({
  totalJourneys: z.number().int(),
  completedJourneys: z.number().int(),
  forfeitedJourneys: z.number().int(),
  averageDisciplineScore: z.number(),
  currentAcquittedStreak: z.number().int(),
  bestAcquittedStreak: z.number().int(),
  totalFocusMinutes: z.number().int(),
  totalBreakMinutes: z.number().int(),
  totalPetitions: z.number().int(),
  approvedPetitions: z.number().int(),
  petitionApprovalRate: z.number(),
  totalViolationStrikes: z.number().int(),
  recentHistory: z.array(
    z.object({
      journeyId: z.string(),
      title: z.string(),
      date: z.string(),
      status: JourneyStatusSchema,
      disciplineScore: z.number().int().nullable(),
      focusMinutes: z.number().int(),
    })
  ),
});
export type DisciplineAnalytics = z.infer<typeof DisciplineAnalyticsSchema>;

export const WsEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("enforcement_state"),
    payload: EnforcementStateSchema,
  }),
  z.object({
    type: z.literal("courtroom_message"),
    payload: CourtroomMessageSchema,
  }),
  z.object({
    type: z.literal("lease_violation"),
    payload: z.object({
      leaseId: z.string(),
      journeyId: z.string(),
      url: z.string(),
      title: z.string(),
      reason: z.string(),
      violationStrikes: z.number().int(),
      maxStrikes: z.number().int(),
      leaseRevoked: z.boolean(),
    }),
  }),
]);
export type WsEvent = z.infer<typeof WsEventSchema>;

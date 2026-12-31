import { z } from "zod";

export const AIProviderSchema = z.enum(["google", "anthropic", "openai"]);
export type AIProvider = z.infer<typeof AIProviderSchema>;

export const DEFAULT_MODELS_BY_PROVIDER: Record<
  AIProvider,
  { fastModel: string; judgeModel: string; label: string }
> = {
  google: {
    label: "Google Gemini",
    fastModel: "gemini-2.5-flash",
    judgeModel: "gemini-2.5-pro",
  },
  anthropic: {
    label: "Anthropic Claude",
    fastModel: "claude-3-5-haiku-latest",
    judgeModel: "claude-sonnet-4-20250514",
  },
  openai: {
    label: "OpenAI",
    fastModel: "gpt-4.1-mini",
    judgeModel: "gpt-4.1",
  },
};

export const JudgeIntensitySchema = z.enum(["lenient", "balanced", "ironclad"]);
export type JudgeIntensity = z.infer<typeof JudgeIntensitySchema>;

export const INTENSITY_METADATA: Record<
  JudgeIntensity,
  {
    label: string;
    subtitle: string;
    breakRatioRange: [number, number];
    defaultMaxStrikes: number;
    earlyExitPolicy: "cooldown_penalty" | "emergency_petition" | "hard_locked";
    promptDirective: string;
  }
> = {
  lenient: {
    label: "Lenient",
    subtitle: "Encouraging standard; rewards honest engagement",
    breakRatioRange: [0.15, 0.25],
    defaultMaxStrikes: 3,
    earlyExitPolicy: "cooldown_penalty",
    promptDirective:
      "Evaluate generously. Approve breaks or reasonable exceptions whenever the user shows genuine effort toward their goal. Only cross-examine if the submission is completely empty or blatantly fabricated. Grant ~15-25% of recent focus work time as break minutes.",
  },
  balanced: {
    label: "Balanced",
    subtitle: "Firm accountability; verifies concrete progress",
    breakRatioRange: [0.1, 0.18],
    defaultMaxStrikes: 2,
    earlyExitPolicy: "emergency_petition",
    promptDirective:
      "Hold a firm, fair standard. Compare the user's claims against their Journey Goal, milestones, prior messages, and local app-usage snapshot (if provided). If proof is vague or contradicts app/idle telemetry, ask 1-2 pointed cross-examination questions (`needs_clarification`) before granting a break. Grant ~10-18% of verified focus time as break minutes.",
  },
  ironclad: {
    label: "Ironclad",
    subtitle: "Uncompromising lock; demands tangible evidence & screenshots",
    breakRatioRange: [0.06, 0.12],
    defaultMaxStrikes: 1,
    earlyExitPolicy: "hard_locked",
    promptDirective:
      "Enforce rigorous standards. Do NOT accept vague prose claims alone when tangible proof (screenshots, code/text excerpts, specific results, or corroborating app-usage activity) should exist. Cross-examine aggressively on inconsistencies or high idle time. Keep breaks short (~6-12% of deep focus time) and scope exceptions as tightly as possible.",
  },
};

export const JudgeToneSchema = z.enum([
  "stoic_mentor",
  "tough_prosecutor",
  "encouraging_coach",
]);
export type JudgeTone = z.infer<typeof JudgeToneSchema>;

export const TONE_METADATA: Record<
  JudgeTone,
  { label: string; description: string; voicePrompt: string }
> = {
  stoic_mentor: {
    label: "Stoic Mentor",
    description: "Calm, composed, philosophical, and razor-clear",
    voicePrompt:
      "Speak like a composed Stoic magistrate and mentor: calm, concise, principled, zero fluff, appealing to craft, integrity, and self-mastery.",
  },
  tough_prosecutor: {
    label: "Tough Prosecutor",
    description: "Sharp courtroom cross-examiner who spots every excuse",
    voicePrompt:
      "Speak like a sharp, witty courtroom judge and prosecutor: incisive, skeptical of rationalizations, calling out weak alibis directly while respecting indisputable evidence.",
  },
  encouraging_coach: {
    label: "Encouraging Coach",
    description: "Warm, constructive accountability partner",
    voicePrompt:
      "Speak like a warm yet disciplined performance coach: supportive, energizing, and constructive while still upholding the configured intensity threshold honestly.",
  },
};

export const JourneyModeSchema = z.enum(["scheduled", "instant"]);
export type JourneyMode = z.infer<typeof JourneyModeSchema>;

export const JourneyStatusSchema = z.enum([
  "scheduled",
  "active",
  "awaiting_verdict",
  "completed",
  "forfeited",
]);
export type JourneyStatus = z.infer<typeof JourneyStatusSchema>;

export const BlockRuleKindSchema = z.enum(["domain", "app", "allowance"]);
export type BlockRuleKind = z.infer<typeof BlockRuleKindSchema>;

export const BlockCategorySchema = z.enum([
  "social_media",
  "video_streaming",
  "gaming",
  "news_forums",
  "shopping",
  "music_audio",
  "custom",
]);
export type BlockCategory = z.infer<typeof BlockCategorySchema>;

export const PetitionTypeSchema = z.enum([
  "check_in",
  "break",
  "exception",
  "emergency_exit",
  "final_hearing",
]);
export type PetitionType = z.infer<typeof PetitionTypeSchema>;

export const CourtroomRoleSchema = z.enum(["user", "judge", "system"]);
export type CourtroomRole = z.infer<typeof CourtroomRoleSchema>;

export const LeaseTypeSchema = z.enum(["break", "scoped_exception"]);
export type LeaseType = z.infer<typeof LeaseTypeSchema>;

export const LeaseStatusSchema = z.enum(["active", "expired", "revoked"]);
export type LeaseStatus = z.infer<typeof LeaseStatusSchema>;

export const RulingOutcomeSchema = z.enum([
  "approved",
  "partial",
  "denied",
  "needs_clarification",
]);
export type RulingOutcome = z.infer<typeof RulingOutcomeSchema>;

import { Output, generateText, type LanguageModel, type UserContent } from "ai";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createOpenAI } from "@ai-sdk/openai";
import { z } from "zod";
import {
  DEFAULT_MODELS_BY_PROVIDER,
  INTENSITY_METADATA,
  TONE_METADATA,
  VerdictCardSchema,
  type AIProvider,
  type ActivitySnapshot,
  type BlockRule,
  type CourtroomMessage,
  type CourtroomPetitionRequest,
  type Journey,
  type JudgeTone,
  type Lease,
  type PageAuditRequest,
  type TestAIConnectionResponse,
  type VerdictCard,
} from "@judif/shared";
import type { appSettingsTable } from "../db/schema.js";

export class JudgeConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "JudgeConfigurationError";
  }
}

export interface EvaluatePetitionInput {
  settings: typeof appSettingsTable.$inferSelect;
  journey: Journey;
  history: CourtroomMessage[];
  leases: Lease[];
  profileRules: BlockRule[];
  petition: CourtroomPetitionRequest;
  effectiveActivitySnapshot?: ActivitySnapshot;
}

export interface AuditPageInput {
  settings: typeof appSettingsTable.$inferSelect;
  journey: Journey;
  lease: Lease;
  page: PageAuditRequest;
}

export interface PageScopeClassification {
  allowed: boolean;
  reason: string;
}

export interface JudgeEngine {
  testConnection(params: {
    settings: typeof appSettingsTable.$inferSelect;
    providerOverride?: AIProvider;
    apiKeyOverride?: string;
    modelOverride?: string;
  }): Promise<TestAIConnectionResponse>;

  evaluatePetition(input: EvaluatePetitionInput): Promise<VerdictCard>;

  classifyPageScope(input: AuditPageInput): Promise<PageScopeClassification>;
}

const PageScopeOutputSchema = z.object({
  allowed: z.boolean(),
  reason: z.string(),
});

function resolveApiKey(
  settings: typeof appSettingsTable.$inferSelect,
  provider: AIProvider,
  override?: string
): string {
  const candidate =
    override?.trim() ||
    (provider === "google"
      ? settings.googleApiKey
      : provider === "anthropic"
        ? settings.anthropicApiKey
        : settings.openaiApiKey
    )?.trim();

  if (!candidate) {
    const label = DEFAULT_MODELS_BY_PROVIDER[provider].label;
    throw new JudgeConfigurationError(
      `No API key configured for ${label}. Add your ${label} API key in Chambers Settings.`
    );
  }
  return candidate;
}

function createLanguageModel(
  provider: AIProvider,
  apiKey: string,
  modelId: string
): LanguageModel {
  switch (provider) {
    case "google": {
      const google = createGoogleGenerativeAI({ apiKey });
      return google(modelId);
    }
    case "anthropic": {
      const anthropic = createAnthropic({ apiKey });
      return anthropic(modelId);
    }
    case "openai": {
      const openai = createOpenAI({ apiKey });
      return openai(modelId);
    }
  }
}

function formatActivityForPrompt(snapshot?: ActivitySnapshot): string {
  if (!snapshot) {
    return "No local app/window telemetry shared for this petition.";
  }
  const workMins = Math.round(snapshot.activeWorkSeconds / 60);
  const idleMins = Math.round(snapshot.idleSeconds / 60);
  const appLines = snapshot.topApps
    .map(
      (a) =>
        `  - ${a.appName}: ${Math.round(a.seconds / 60)}m${
          a.windowTitleSample ? ` (sample title: "${a.windowTitleSample}")` : ""
        }`
    )
    .join("\n");

  return [
    `Local OS Activity Telemetry (${snapshot.windowStart} -> ${snapshot.windowEnd}):`,
    `  Active Work Time: ${workMins} minutes | Idle Time: ${idleMins} minutes`,
    appLines ? `  Top Foreground Apps:\n${appLines}` : "  Top Foreground Apps: none logged",
  ].join("\n");
}

function buildCourtroomSystemPrompt(
  journey: Journey,
  tone: JudgeTone,
  leases: Lease[],
  profileRules: BlockRule[]
): string {
  const intensityMeta = INTENSITY_METADATA[journey.intensity];
  const toneMeta = TONE_METADATA[tone];

  const elapsedMinutes = journey.actualStart
    ? Math.max(
        0,
        Math.round((Date.now() - new Date(journey.actualStart).getTime()) / 60_000)
      )
    : 0;

  const milestonesSummary =
    journey.milestones.length > 0
      ? journey.milestones
          .map(
            (m, idx) =>
              `  ${idx + 1}. [${m.isCompleted ? "COMPLETED" : "PENDING"}] ${m.title}`
          )
          .join("\n")
      : "  (No explicit sub-milestones listed; judge against overall Goal Title & Description)";

  const breakLeases = leases.filter((l) => l.type === "break");
  const exceptionLeases = leases.filter((l) => l.type === "scoped_exception");
  const totalStrikes = leases.reduce((acc, l) => acc + l.violationStrikes, 0);

  const blockedDomains = profileRules
    .filter((r) => r.isEnabled && r.kind === "domain")
    .map((r) => r.pattern)
    .join(", ");
  const blockedApps = profileRules
    .filter((r) => r.isEnabled && r.kind === "app")
    .map((r) => r.pattern)
    .join(", ");

  return `You are Judif, the presiding AI Judge of a focus and accountability system.

## Persona & Voice (${toneMeta.label})
${toneMeta.voicePrompt}

## Intensity Standard: ${intensityMeta.label.toUpperCase()}
${intensityMeta.promptDirective}
Default max violation strikes for scoped exceptions at this intensity: ${intensityMeta.defaultMaxStrikes}.

## Active Journey Docket
- Goal Title: ${journey.title}
- Goal Description: ${journey.description || "(none)"}
- Scheduled Window: ${journey.scheduledStart} -> ${journey.scheduledEnd}
- Elapsed Active Time: ${elapsedMinutes} minutes
- Require Passing Verdict To Unlock At End: ${journey.requireVerdictToUnlock || journey.intensity === "ironclad"}
- Milestones:
${milestonesSummary}

## Prior Lease & Discipline Context Today
- Breaks Granted So Far: ${breakLeases.length} (${breakLeases.reduce((s, l) => s + l.durationMinutes, 0)} total minutes)
- Scoped Exceptions Granted So Far: ${exceptionLeases.length}
- Lease Violation Strikes Today: ${totalStrikes}
- Currently Blocked Domains: ${blockedDomains || "none"}
- Currently Blocked Desktop Apps: ${blockedApps || "none"}

## Rules By Petition Type
1. "check_in": Evaluate progress honestly, set grantedLease to null, allowEmergencyExit to false, finalVerdict to null.
2. "break":
   - If the user's proof is too vague for ${intensityMeta.label} intensity (or contradicts local app/idle telemetry) AND you haven't already cross-examined them on this specific point, return outcome="needs_clarification" with 1-2 sharp followUpQuestions and grantedLease=null.
   - If approved or partial, populate grantedLease with type="break", reasonable durationMinutes, and allowedDomains/allowedApps matching requested leisure targets (clean hostnames like "youtube.com" or exact ".exe" names from blocked list), allowedTopicScope=null.
   - If denied, set grantedLease=null and explain clearly what concrete proof or progress is required first.
3. "exception":
   - The user wants temporary access to a normally blocked platform (e.g. YouTube, Reddit, Google) for a productive reason tied to their Journey Goal (e.g. watching a thesis lecture) or background music.
   - Verify legitimacy. If approved/partial, return grantedLease with type="scoped_exception", durationMinutes (typically 15-45), allowedDomains (e.g. ["youtube.com"]), allowedTopicScope describing the exact permitted topic (e.g. "Two-way ANOVA & R regression tutorials for Thesis Phase 6"), blockShorts=true, hideRecommendationFeeds=true, maxStrikes=${intensityMeta.defaultMaxStrikes}.
4. "emergency_exit":
   - Only set allowEmergencyExit=true with outcome="approved" for genuine, urgent real-world emergencies (illness, family/work emergency, critical outage). Never approve for boredom, tiredness, or procrastination.
5. "final_hearing":
   - End-of-Journey evaluation. Populate finalVerdict with:
     - verdictTitle: "acquitted" (score >= 75), "partial_completion" (score 45-74), or "procrastination_guilty" (score < 45)
     - disciplineScore: 0-100 accounting for milestone completion, evidence quality, focus vs. idle telemetry, and violation strikes (${totalStrikes} strikes)
     - summary, strengths, improvements, and recommendedCarryoverMilestones (any unfinished milestones or next logical steps for tomorrow)
     - unlocked: On lenient/balanced (when requireVerdictToUnlock is false), set unlocked=true once they honestly complete this hearing. When requireVerdictToUnlock is true or intensity is "ironclad", ONLY set unlocked=true if they demonstrated genuine completion or earnest full-effort accounting; if they try to skip the hearing with zero effort/gibberish, set outcome="needs_clarification" or unlocked=false!
   - Always set grantedLease=null on final_hearing.`;
}

export class VercelAIJudgeEngine implements JudgeEngine {
  async testConnection(params: {
    settings: typeof appSettingsTable.$inferSelect;
    providerOverride?: AIProvider;
    apiKeyOverride?: string;
    modelOverride?: string;
  }): Promise<TestAIConnectionResponse> {
    const provider =
      params.providerOverride ?? (params.settings.activeProvider as AIProvider);
    const modelId =
      params.modelOverride?.trim() ||
      (params.providerOverride && params.providerOverride !== params.settings.activeProvider
        ? DEFAULT_MODELS_BY_PROVIDER[provider].fastModel
        : params.settings.fastModel);

    const started = Date.now();
    try {
      const apiKey = resolveApiKey(params.settings, provider, params.apiKeyOverride);
      const model = createLanguageModel(provider, apiKey, modelId);
      const toneMeta =
        TONE_METADATA[params.settings.judgeTone as JudgeTone] ??
        TONE_METADATA.stoic_mentor;

      const { text } = await generateText({
        model,
        maxOutputTokens: 80,
        system: `You are Judif, an AI Judge for focus and discipline. ${toneMeta.voicePrompt}`,
        prompt:
          "Deliver a single crisp one-sentence courtroom greeting confirming Chambers are online and ready to preside.",
      });

      return {
        ok: true,
        provider,
        model: modelId,
        latencyMs: Date.now() - started,
        judgeGreeting: text.trim(),
      };
    } catch (err) {
      return {
        ok: false,
        provider,
        model: modelId,
        latencyMs: Date.now() - started,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async evaluatePetition(input: EvaluatePetitionInput): Promise<VerdictCard> {
    const provider = input.settings.activeProvider as AIProvider;
    const apiKey = resolveApiKey(input.settings, provider);
    const model = createLanguageModel(provider, apiKey, input.settings.judgeModel);

    const systemPrompt = buildCourtroomSystemPrompt(
      input.journey,
      input.settings.judgeTone as JudgeTone,
      input.leases,
      input.profileRules
    );

    const priorTranscript =
      input.history.length > 0
        ? input.history
            .slice(-12)
            .map((m) => {
              const roleLabel = m.role.toUpperCase();
              const verdictSummary = m.verdictCard
                ? ` [Ruling: ${m.verdictCard.outcome}, score=${m.verdictCard.score}]`
                : "";
              return `[${m.createdAt}] ${roleLabel} (${m.petitionType})${verdictSummary}: ${m.content}`;
            })
            .join("\n")
        : "(No prior Courtroom messages in this Journey yet.)";

    const textParts: string[] = [
      `## Prior Courtroom Transcript\n${priorTranscript}`,
      `## Current Petition`,
      `- Petition Type: ${input.petition.petitionType}`,
      input.petition.requestedMinutes
        ? `- Requested Duration: ${input.petition.requestedMinutes} minutes`
        : "",
      input.petition.requestedTargets.length > 0
        ? `- Requested Targets to Unblock: ${input.petition.requestedTargets.join(", ")}`
        : "",
      `- Petitioner Statement:\n${input.petition.message}`,
      `## Telemetry Context\n${formatActivityForPrompt(input.effectiveActivitySnapshot)}`,
    ].filter(Boolean);

    const contentParts: UserContent = [{ type: "text", text: textParts.join("\n\n") }];

    for (const attachment of input.petition.attachments) {
      if (attachment.kind === "image") {
        contentParts.push({
          type: "image",
          image: attachment.content,
        });
      } else {
        contentParts.push({
          type: "text",
          text: `### Attached Evidence File (${attachment.name}):\n\`\`\`\n${attachment.content.slice(0, 12_000)}\n\`\`\``,
        });
      }
    }

    const result = await generateText({
      model,
      system: systemPrompt,
      messages: [
        {
          role: "user",
          content: contentParts,
        },
      ],
      output: Output.object({
        schema: VerdictCardSchema,
      }),
    });

    return result.output;
  }

  async classifyPageScope(input: AuditPageInput): Promise<PageScopeClassification> {
    const provider = input.settings.activeProvider as AIProvider;
    const apiKey = resolveApiKey(input.settings, provider);
    const model = createLanguageModel(provider, apiKey, input.settings.fastModel);

    const result = await generateText({
      model,
      temperature: 0,
      system: `You are Judif's rapid compliance bailiff auditing whether a browser tab complies with a narrowly scoped focus exception lease.
Approve ONLY pages, searches, videos, or music streams that genuinely match the Approved Exception Scope (or are directly auxiliary to navigating to it).
Reject entertainment, off-topic rabbit holes, drama, gaming, memes, or unrelated content.`,
      prompt: [
        `Journey Goal: ${input.journey.title} — ${input.journey.description}`,
        `Approved Exception Scope: ${input.lease.allowedTopicScope ?? "Work-related research"}`,
        `Opened URL: ${input.page.url}`,
        `Page Title: ${input.page.pageTitle}`,
        input.page.videoTitle ? `Video Title: ${input.page.videoTitle}` : "",
        input.page.channelName ? `Channel / Author: ${input.page.channelName}` : "",
      ]
        .filter(Boolean)
        .join("\n"),
      output: Output.object({
        schema: PageScopeOutputSchema,
      }),
    });

    return result.output;
  }
}

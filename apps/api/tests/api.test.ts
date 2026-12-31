import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import type {
  EnforcementState,
  Journey,
  PageAuditResponse,
  SettingsResponse,
  VerdictCard,
  WsEvent,
} from "@judif/shared";
import {
  createJudifApp,
  startJudifServer,
  type AuditPageInput,
  type EvaluatePetitionInput,
  type JudgeEngine,
  type JudifAppInstance,
  type PageScopeClassification,
} from "../src/index.js";
import { ironcladChallengesTable } from "../src/db/schema.js";
import { eq } from "drizzle-orm";

class MockJudgeEngine implements JudgeEngine {
  public petitionCalls: EvaluatePetitionInput[] = [];
  public pageAuditCalls: AuditPageInput[] = [];
  public nextVerdict!: (input: EvaluatePetitionInput) => VerdictCard;
  public nextPageScope: (input: AuditPageInput) => PageScopeClassification = (
    input
  ) => {
    const title = (input.page.videoTitle ?? input.page.pageTitle).toLowerCase();
    if (title.includes("anova") || title.includes("regression")) {
      return {
        allowed: true,
        reason: "Directly covers ANOVA / regression statistics for thesis.",
      };
    }
    return {
      allowed: false,
      reason: "Off-topic entertainment video outside thesis scope.",
    };
  };

  async testConnection(params: {
    providerOverride?: "google" | "anthropic" | "openai";
    modelOverride?: string;
  }) {
    return {
      ok: true,
      provider: params.providerOverride ?? ("google" as const),
      model: params.modelOverride ?? "gemini-2.5-flash",
      latencyMs: 42,
      judgeGreeting: "Chambers are in session. Present your docket.",
    };
  }

  async evaluatePetition(input: EvaluatePetitionInput): Promise<VerdictCard> {
    this.petitionCalls.push(input);
    return this.nextVerdict(input);
  }

  async classifyPageScope(
    input: AuditPageInput
  ): Promise<PageScopeClassification> {
    this.pageAuditCalls.push(input);
    return this.nextPageScope(input);
  }
}

describe("Judif Chambers API — Phase 1 End-to-End Integration", () => {
  let instance: JudifAppInstance;
  let mockJudge: MockJudgeEngine;

  beforeEach(async () => {
    mockJudge = new MockJudgeEngine();
    instance = await createJudifApp({
      dbPath: ":memory:",
      judgeEngine: mockJudge,
      enableBackgroundScheduler: false,
    });
  });

  afterEach(async () => {
    await instance.close();
  });

  async function req(path: string, init?: RequestInit): Promise<Response> {
    return instance.app.request(`http://localhost${path}`, init);
  }

  it("seeds default settings and distraction packs, and masks updated API keys", async () => {
    const res = await req("/api/settings");
    expect(res.status).toBe(200);
    const initial = (await res.json()) as SettingsResponse;
    expect(initial.activeProvider).toBe("google");
    expect(initial.defaultIntensity).toBe("balanced");
    expect(initial.judgeTone).toBe("stoic_mentor");

    const patchRes = await req("/api/settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        activeProvider: "anthropic",
        judgeTone: "tough_prosecutor",
        apiKeys: { anthropic: "sk-ant-api03-1234567890abcdef" },
      }),
    });
    expect(patchRes.status).toBe(200);
    const updated = (await patchRes.json()) as SettingsResponse;
    expect(updated.activeProvider).toBe("anthropic");
    expect(updated.judgeModel).toContain("claude");
    expect(updated.apiKeysConfigured.anthropic).toBe(true);
    expect(updated.maskedApiKeys.anthropic).toBe("sk-a••••cdef");

    const profilesRes = await req("/api/profiles");
    const profiles = (await profilesRes.json()) as Array<{
      isDefault: boolean;
      rules: Array<{ kind: string; pattern: string }>;
    }>;
    expect(profiles.length).toBe(1);
    expect(profiles[0]!.isDefault).toBe(true);
    expect(
      profiles[0]!.rules.some(
        (r) => r.kind === "domain" && r.pattern === "youtube.com"
      )
    ).toBe(true);
    expect(
      profiles[0]!.rules.some(
        (r) => r.kind === "allowance" && r.pattern === "music.youtube.com"
      )
    ).toBe(true);
  });

  it("enforces anti-cheat block-rule locking while an Instant Journey is active", async () => {
    const profiles = (await (await req("/api/profiles")).json()) as Array<{
      id: string;
      rules: Array<{ id: string; kind: string; pattern: string }>;
    }>;
    const ytRule = profiles[0]!.rules.find((r) => r.pattern === "youtube.com")!;

    const createRes = await req("/api/journeys", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Finish Phase 6 of Thesis",
        description: "Complete ANOVA tables and discussion section",
        mode: "instant",
        durationMinutes: 120,
        milestones: [
          { title: "Run ANOVA models in R" },
          { title: "Draft Section 6.3 discussion" },
        ],
      }),
    });
    expect(createRes.status).toBe(201);

    const state = (await (await req("/api/state")).json()) as EnforcementState;
    expect(state.isBlockingActive).toBe(true);
    expect(state.effectiveBlockedDomains).toContain("youtube.com");
    expect(state.standingAllowedDomains).toContain("music.youtube.com");

    // Attempting to delete or disable youtube.com mid-journey must be blocked (403)
    const delRes = await req(`/api/rules/${ytRule.id}`, { method: "DELETE" });
    expect(delRes.status).toBe(403);

    const disableRes = await req(`/api/rules/${ytRule.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ isEnabled: false }),
    });
    expect(disableRes.status).toBe(403);

    // Attempting to sneak in a standing allowance mid-journey must also be blocked (403)
    const sneakAllowance = await req("/api/rules", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        kind: "allowance",
        pattern: "youtube.com",
      }),
    });
    expect(sneakAllowance.status).toBe(403);

    // Adding a NEW distraction block rule mid-journey IS permitted
    const addBlock = await req("/api/rules", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        kind: "domain",
        pattern: "https://www.DistractingSite.com/feed",
      }),
    });
    expect(addBlock.status).toBe(201);
    const updatedState = (await (
      await req("/api/state")
    ).json()) as EnforcementState;
    expect(updatedState.effectiveBlockedDomains).toContain(
      "distractingsite.com"
    );
  });

  it("handles Courtroom cross-examination, multimodal evidence + OS activity telemetry, and break lease lifecycle", async () => {
    const journey = (await (
      await req("/api/journeys", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "Thesis Phase 6",
          mode: "instant",
          durationMinutes: 180,
          milestones: [{ title: "Complete Table 6.1" }],
        }),
      })
    ).json()) as Journey;

    // Record local work-app telemetry
    const telemetryRes = await req("/api/telemetry/activity", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        journeyId: journey.id,
        entries: [
          {
            appName: "WINWORD.EXE",
            windowTitle: "Thesis_Phase6.docx - Word",
            seconds: 5400,
            isIdle: false,
          },
          {
            appName: "Idle",
            windowTitle: "",
            seconds: 300,
            isIdle: true,
          },
        ],
      }),
    });
    expect(telemetryRes.status).toBe(200);

    // Step 1: Vague break request triggers cross-examination (`needs_clarification`)
    mockJudge.nextVerdict = () => ({
      outcome: "needs_clarification",
      score: 40,
      headline: "Evidence Insufficient",
      reasoning: "You state you worked on Table 6.1, yet provided no specifics.",
      followUpQuestions: [
        "Paste a screenshot of Table 6.1 or summarize the F-statistic results.",
      ],
      grantedLease: null,
      allowEmergencyExit: false,
      finalVerdict: null,
    });

    const firstPetition = await req(
      `/api/journeys/${journey.id}/courtroom/petition`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          petitionType: "break",
          message: "I worked a lot, can I have YouTube for 20 minutes?",
          requestedMinutes: 20,
          requestedTargets: ["youtube.com"],
        }),
      }
    );
    expect(firstPetition.status).toBe(200);
    const firstBody = (await firstPetition.json()) as {
      createdLease: unknown;
      judgeMessage: { verdictCard: VerdictCard };
    };
    expect(firstBody.createdLease).toBeNull();
    expect(firstBody.judgeMessage.verdictCard.outcome).toBe(
      "needs_clarification"
    );

    // Verify activity telemetry was automatically fed to the Judge
    expect(
      mockJudge.petitionCalls[0]!.effectiveActivitySnapshot?.activeWorkSeconds
    ).toBe(5400);

    // Step 2: Follow-up with screenshot + completed milestone earns a 15-minute break lease
    mockJudge.nextVerdict = () => ({
      outcome: "approved",
      score: 88,
      headline: "Break Granted — Solid Progress",
      reasoning:
        "Screenshot and Word activity confirm 90 minutes of focused work on Table 6.1.",
      followUpQuestions: [],
      grantedLease: {
        type: "break",
        durationMinutes: 15,
        allowedDomains: ["youtube.com"],
        allowedApps: [],
        allowedTopicScope: null,
        blockShorts: false,
        hideRecommendationFeeds: false,
        maxStrikes: 2,
      },
      allowEmergencyExit: false,
      finalVerdict: null,
    });

    const secondPetition = await req(
      `/api/journeys/${journey.id}/courtroom/petition`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          petitionType: "break",
          message: "Here is the screenshot of Table 6.1 with p < 0.01.",
          completedMilestoneIds: [journey.milestones[0]!.id],
          attachments: [
            {
              id: "att-1",
              kind: "image",
              name: "table_6_1.png",
              mimeType: "image/png",
              content: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAUA",
            },
          ],
        }),
      }
    );
    expect(secondPetition.status).toBe(200);
    const secondBody = (await secondPetition.json()) as {
      createdLease: { id: string; durationMinutes: number };
      journey: Journey;
    };
    expect(secondBody.createdLease.durationMinutes).toBe(15);
    expect(secondBody.journey.milestones[0]!.isCompleted).toBe(true);

    // While break lease is active, youtube.com is temporarily removed from effectiveBlockedDomains
    const duringBreak = (await (
      await req("/api/state")
    ).json()) as EnforcementState;
    expect(duringBreak.effectiveBlockedDomains).not.toContain("youtube.com");

    // Advance scheduler past break expiration and automatically re-blocks youtube.com
    await instance.deps.scheduler.tick(
      new Date(Date.now() + 16 * 60 * 1000)
    );
    const afterBreak = (await (
      await req("/api/state")
    ).json()) as EnforcementState;
    expect(afterBreak.effectiveBlockedDomains).toContain("youtube.com");
  });

  it("audits Scoped Exception Leases live: allows music standing allowance, blocks /shorts, caches valid thesis videos, and revokes lease on max strikes", async () => {
    const journey = (await (
      await req("/api/journeys", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "Thesis Phase 6 Statistical Models",
          mode: "instant",
          intensity: "balanced",
          durationMinutes: 120,
        }),
      })
    ).json()) as Journey;

    // 1. Before lease: youtube.com is blocked, while music.youtube.com is allowed by standing rule
    const blockedYt = (await (
      await req("/api/leases/audit-page", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: "https://www.youtube.com/watch?v=123",
          domain: "www.youtube.com",
          pageTitle: "Random Video",
        }),
      })
    ).json()) as PageAuditResponse;
    expect(blockedYt.allowed).toBe(false);
    expect(blockedYt.action).toBe("block_no_active_lease");

    const allowedMusic = (await (
      await req("/api/leases/audit-page", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: "https://music.youtube.com/watch?v=lofi",
          domain: "music.youtube.com",
          pageTitle: "Lofi Study Stream",
        }),
      })
    ).json()) as PageAuditResponse;
    expect(allowedMusic.allowed).toBe(true);

    // 2. Petition Judif for a 25-minute Scoped Exception Lease on YouTube for ANOVA tutorials
    mockJudge.nextVerdict = () => ({
      outcome: "approved",
      score: 90,
      headline: "Scoped Research Lease Granted",
      reasoning:
        "Permitting 25 minutes on YouTube strictly for ANOVA in R tutorials.",
      followUpQuestions: [],
      grantedLease: {
        type: "scoped_exception",
        durationMinutes: 25,
        allowedDomains: ["youtube.com"],
        allowedApps: [],
        allowedTopicScope: "Two-way ANOVA and regression tutorials in R",
        blockShorts: true,
        hideRecommendationFeeds: true,
        maxStrikes: 2,
      },
      allowEmergencyExit: false,
      finalVerdict: null,
    });

    await req(`/api/journeys/${journey.id}/courtroom/petition`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        petitionType: "exception",
        message: "I need YouTube to watch a tutorial on two-way ANOVA in R.",
      }),
    });

    // 3. Bare youtube.com/ landing page is allowed with hidden feeds & zero fast-LLM calls
    const landingAudit = (await (
      await req("/api/leases/audit-page", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: "https://www.youtube.com/",
          domain: "youtube.com",
          pageTitle: "YouTube",
        }),
      })
    ).json()) as PageAuditResponse;
    expect(landingAudit.allowed).toBe(true);
    expect(landingAudit.hideRecommendationFeeds).toBe(true);
    expect(mockJudge.pageAuditCalls.length).toBe(0);

    // 4. YouTube Shorts are hard-blocked immediately
    const shortsAudit = (await (
      await req("/api/leases/audit-page", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: "https://www.youtube.com/shorts/funnycat",
          domain: "youtube.com",
          pageTitle: "Funny Cat #shorts",
          isShorts: true,
        }),
      })
    ).json()) as PageAuditResponse;
    expect(shortsAudit.allowed).toBe(false);
    expect(shortsAudit.action).toBe("block_shorts_forbidden");

    // 5. Relevant ANOVA tutorial passes Fast Classifier and caches result
    const validVideoPayload = {
      url: "https://www.youtube.com/watch?v=r_anova_01",
      domain: "youtube.com",
      pageTitle: "Two-Way ANOVA in R - YouTube",
      videoTitle: "Two-Way ANOVA in R Step by Step",
      channelName: "StatQuest",
    };
    const firstValid = (await (
      await req("/api/leases/audit-page", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(validVideoPayload),
      })
    ).json()) as PageAuditResponse;
    expect(firstValid.allowed).toBe(true);
    expect(firstValid.cached).toBe(false);
    expect(mockJudge.pageAuditCalls.length).toBe(1);

    const secondValid = (await (
      await req("/api/leases/audit-page", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(validVideoPayload),
      })
    ).json()) as PageAuditResponse;
    expect(secondValid.allowed).toBe(true);
    expect(secondValid.cached).toBe(true);
    expect(mockJudge.pageAuditCalls.length).toBe(1);

    // 6. Off-topic videos accumulate 2 strikes and auto-revoke the lease
    const strike1 = (await (
      await req("/api/leases/audit-page", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: "https://www.youtube.com/watch?v=game1",
          domain: "youtube.com",
          videoTitle: "Top 10 Gaming Moments",
        }),
      })
    ).json()) as PageAuditResponse;
    expect(strike1.allowed).toBe(false);
    expect(strike1.action).toBe("objection_scope_violation");
    expect(strike1.violationStrikes).toBe(1);

    const strike2 = (await (
      await req("/api/leases/audit-page", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: "https://www.youtube.com/watch?v=game2",
          domain: "youtube.com",
          videoTitle: "Funny Stream Highlights",
        }),
      })
    ).json()) as PageAuditResponse;
    expect(strike2.allowed).toBe(false);
    expect(strike2.violationStrikes).toBe(2);
    expect(strike2.reason).toContain("Lease Revoked");

    // Lease is now revoked — youtube.com is fully re-blocked
    const stateAfterRevoke = (await (
      await req("/api/state")
    ).json()) as EnforcementState;
    expect(stateAfterRevoke.activeLeases.length).toBe(0);
    expect(stateAfterRevoke.effectiveBlockedDomains).toContain("youtube.com");
  });

  it("handles Mandatory Final Verdict Hearing, milestone rollover, scheduled auto-start, Ironclad failsafe, and real WebSocket push", async () => {
    const liveServer = await startJudifServer({
      port: 0,
      dbPath: ":memory:",
      judgeEngine: mockJudge,
      enableBackgroundScheduler: false,
    });

    try {
      const baseUrl = `http://127.0.0.1:${liveServer.port}`;
      const wsEvents: WsEvent[] = [];

      const ws = new WebSocket(`ws://127.0.0.1:${liveServer.port}/ws`);
      await new Promise<void>((resolveWs, rejectWs) => {
        ws.on("message", (raw) => {
          wsEvents.push(JSON.parse(raw.toString()) as WsEvent);
          if (wsEvents.length === 1) resolveWs();
        });
        ws.on("error", rejectWs);
      });
      expect(wsEvents[0]!.type).toBe("enforcement_state");

      // Start an Ironclad Journey with 2 milestones
      const createRes = await fetch(`${baseUrl}/api/journeys`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "Ironclad Thesis Sprint",
          mode: "instant",
          intensity: "ironclad",
          durationMinutes: 60,
          milestones: [
            { title: "Complete Section 6.1" },
            { title: "Complete Section 6.2" },
          ],
        }),
      });
      const ironJourney = (await createRes.json()) as Journey;

      // Lenient forfeit & emergency exit petitions are both 403 under Ironclad
      const forfeitAttempt = await fetch(
        `${baseUrl}/api/journeys/${ironJourney.id}/forfeit-lenient`,
        { method: "POST" }
      );
      expect(forfeitAttempt.status).toBe(403);

      const emergencyAttempt = await fetch(
        `${baseUrl}/api/journeys/${ironJourney.id}/courtroom/petition`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            petitionType: "emergency_exit",
            message: "Let me out early please",
          }),
        }
      );
      expect(emergencyAttempt.status).toBe(403);

      // Scheduled end arrives and transitions to awaiting_verdict, blocks stay ACTIVE
      await liveServer.deps.scheduler.tick(
        new Date(Date.now() + 65 * 60 * 1000)
      );
      const awaitingState = (await (
        await fetch(`${baseUrl}/api/state`)
      ).json()) as EnforcementState;
      expect(awaitingState.activeJourney?.status).toBe("awaiting_verdict");
      expect(awaitingState.isBlockingActive).toBe(true);

      // Submitting an unconvincing Final Verdict on Ironclad (`unlocked: false`) keeps Journey locked
      mockJudge.nextVerdict = () => ({
        outcome: "denied",
        score: 30,
        headline: "Verdict Withheld — Proof Missing",
        reasoning: "Submit proof of Section 6.1 completion before unlock.",
        followUpQuestions: [],
        grantedLease: null,
        allowEmergencyExit: false,
        finalVerdict: {
          verdictTitle: "procrastination_guilty",
          disciplineScore: 30,
          summary: "Insufficient proof submitted.",
          strengths: [],
          improvements: ["Attach actual draft"],
          recommendedCarryoverMilestones: ["Complete Section 6.2"],
          unlocked: false,
        },
      });

      await fetch(
        `${baseUrl}/api/journeys/${ironJourney.id}/courtroom/petition`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            petitionType: "final_hearing",
            message: "I did nothing.",
          }),
        }
      );
      const stillLocked = (await (
        await fetch(`${baseUrl}/api/state`)
      ).json()) as EnforcementState;
      expect(stillLocked.isBlockingActive).toBe(true);

      // Submitting passing Final Verdict (`unlocked: true`) completes & unlocks Journey
      mockJudge.nextVerdict = () => ({
        outcome: "approved",
        score: 85,
        headline: "Acquitted — Strong Execution",
        reasoning: "Section 6.1 thoroughly completed; rolling 6.2 to tomorrow.",
        followUpQuestions: [],
        grantedLease: null,
        allowEmergencyExit: false,
        finalVerdict: {
          verdictTitle: "acquitted",
          disciplineScore: 85,
          summary: "Strong thesis sprint.",
          strengths: ["Deep uninterrupted work"],
          improvements: ["Start 6.2 first thing tomorrow"],
          recommendedCarryoverMilestones: ["Polish citations for Phase 6"],
          unlocked: true,
        },
      });

      await fetch(
        `${baseUrl}/api/journeys/${ironJourney.id}/courtroom/petition`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            petitionType: "final_hearing",
            message: "Completed Section 6.1 in full.",
            completedMilestoneIds: [ironJourney.milestones[0]!.id],
          }),
        }
      );

      const unlockedState = (await (
        await fetch(`${baseUrl}/api/state`)
      ).json()) as EnforcementState;
      expect(unlockedState.isBlockingActive).toBe(false);

      // Roll unfinished milestone and Judge recommendation into tomorrow's Scheduled Journey
      const tomorrowStart = new Date(Date.now() + 12 * 60 * 60_000);
      const tomorrowEnd = new Date(tomorrowStart.getTime() + 4 * 60 * 60_000);
      const rolloverRes = await fetch(
        `${baseUrl}/api/journeys/${ironJourney.id}/rollover`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            scheduledStart: tomorrowStart.toISOString(),
            scheduledEnd: tomorrowEnd.toISOString(),
          }),
        }
      );
      expect(rolloverRes.status).toBe(201);
      const tomorrowJourney = (await rolloverRes.json()) as Journey;
      expect(tomorrowJourney.status).toBe("scheduled");
      expect(tomorrowJourney.milestones.map((m) => m.title)).toEqual([
        "Complete Section 6.2",
        "Polish citations for Phase 6",
      ]);

      // When tomorrow morning arrives, scheduler automatically activates tomorrow's Journey
      await liveServer.deps.scheduler.tick(
        new Date(tomorrowStart.getTime() + 1000)
      );
      const tomorrowActiveState = (await (
        await fetch(`${baseUrl}/api/state`)
      ).json()) as EnforcementState;
      expect(tomorrowActiveState.isBlockingActive).toBe(true);
      expect(tomorrowActiveState.activeJourney?.id).toBe(tomorrowJourney.id);

      // Test Ironclad 15-minute emergency failsafe challenge & exact passage verification
      const chalRes = await fetch(
        `${baseUrl}/api/journeys/${tomorrowJourney.id}/failsafe/challenge`,
        { method: "POST" }
      );
      const challenge = (await chalRes.json()) as {
        challengeId: string;
        passageToType: string;
      };

      // Rejects early verification before 15m cooldown expires
      const earlyVerify = await fetch(
        `${baseUrl}/api/journeys/${tomorrowJourney.id}/failsafe/verify`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            challengeId: challenge.challengeId,
            typedPassage: challenge.passageToType,
          }),
        }
      );
      expect(earlyVerify.status).toBe(403);

      // Fast-forward challenge unlock timestamp in DB to simulate 15m elapsed
      await liveServer.deps.db
        .update(ironcladChallengesTable)
        .set({ unlocksAt: new Date(Date.now() - 1000).toISOString() })
        .where(eq(ironcladChallengesTable.id, challenge.challengeId));

      // Wrong passage rejected (400), exact passage unlocks (200)
      const wrongPassage = await fetch(
        `${baseUrl}/api/journeys/${tomorrowJourney.id}/failsafe/verify`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            challengeId: challenge.challengeId,
            typedPassage: "wrong text",
          }),
        }
      );
      expect(wrongPassage.status).toBe(400);

      const validVerify = await fetch(
        `${baseUrl}/api/journeys/${tomorrowJourney.id}/failsafe/verify`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            challengeId: challenge.challengeId,
            typedPassage: challenge.passageToType,
          }),
        }
      );
      expect(validVerify.status).toBe(200);

      // Verify Analytics summary
      const analyticsRes = await fetch(`${baseUrl}/api/analytics`);
      const analytics = (await analyticsRes.json()) as {
        totalJourneys: number;
        completedJourneys: number;
        forfeitedJourneys: number;
      };
      expect(analytics.totalJourneys).toBe(2);
      expect(analytics.completedJourneys).toBe(1);
      expect(analytics.forfeitedJourneys).toBe(1);
      expect(wsEvents.length).toBeGreaterThan(2);

      ws.close();
    } finally {
      await liveServer.stopServer();
    }
  });
});

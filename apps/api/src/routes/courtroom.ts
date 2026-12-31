import { Hono } from "hono";
import { and, asc, eq, inArray } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import {
  CourtroomPetitionRequestSchema,
  INTENSITY_METADATA,
  PageAuditRequestSchema,
  domainMatches,
  normalizeDomain,
  type Lease,
  type PageAuditResponse,
} from "@judif/shared";
import {
  appSettingsTable,
  blockRulesTable,
  courtroomMessagesTable,
  journeyMilestonesTable,
  journeysTable,
  leaseAuditEventsTable,
  leasesTable,
} from "../db/schema.js";
import {
  buildRecentActivitySnapshot,
  computeEnforcementState,
  loadJourneyWithMilestones,
} from "../services/enforcement-service.js";
import { JudgeConfigurationError } from "../services/judge-service.js";
import {
  mapBlockRuleRow,
  mapCourtroomMessageRow,
  mapLeaseRow,
} from "../services/mappers.js";
import type { AppDependencies } from "../types.js";

function computeAuditCacheKey(urlStr: string, videoTitle?: string): string {
  try {
    const parsed = new URL(urlStr);
    const host = parsed.hostname.replace(/^www\./, "").toLowerCase();
    // video ID (`v`) + normalized title
    if (host.endsWith("youtube.com") && parsed.pathname === "/watch") {
      const videoId = parsed.searchParams.get("v") ?? "";
      return `yt:${videoId}:${(videoTitle ?? "").trim().toLowerCase()}`;
    }
    if (parsed.searchParams.has("search_query")) {
      return `${host}:search:${parsed.searchParams.get("search_query")?.trim().toLowerCase()}`;
    }
    if (parsed.searchParams.has("q")) {
      return `${host}:q:${parsed.searchParams.get("q")?.trim().toLowerCase()}`;
    }
    return `${host}${parsed.pathname}`.toLowerCase();
  } catch {
    return urlStr.trim().toLowerCase();
  }
}

function isBareSearchLandingPage(urlStr: string): boolean {
  try {
    const parsed = new URL(urlStr);
    const path = parsed.pathname;
    if (path !== "/" && path !== "") return false;
    return (
      !parsed.searchParams.has("v") &&
      !parsed.searchParams.has("search_query") &&
      !parsed.searchParams.has("q")
    );
  } catch {
    return false;
  }
}

export function createCourtroomRouter(deps: AppDependencies): Hono {
  const router = new Hono();

  router.get("/journeys/:id/courtroom", async (c) => {
    const journeyId = c.req.param("id");
    const [journeyRow] = await deps.db
      .select()
      .from(journeysTable)
      .where(eq(journeysTable.id, journeyId))
      .limit(1);

    if (!journeyRow) {
      return c.json({ error: "Journey not found" }, 404);
    }

    const messages = await deps.db
      .select()
      .from(courtroomMessagesTable)
      .where(eq(courtroomMessagesTable.journeyId, journeyId))
      .orderBy(asc(courtroomMessagesTable.createdAt));

    const leases = await deps.db
      .select()
      .from(leasesTable)
      .where(eq(leasesTable.journeyId, journeyId))
      .orderBy(asc(leasesTable.grantedAt));

    return c.json({
      messages: messages.map(mapCourtroomMessageRow),
      leases: leases.map(mapLeaseRow),
    });
  });

  router.post("/journeys/:id/courtroom/petition", async (c) => {
    const journeyId = c.req.param("id");
    const body = await c.req.json();
    const parsed = CourtroomPetitionRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: "Invalid petition payload", details: parsed.error.flatten() },
        400
      );
    }

    const [journeyRow] = await deps.db
      .select()
      .from(journeysTable)
      .where(eq(journeysTable.id, journeyId))
      .limit(1);

    if (!journeyRow) {
      return c.json({ error: "Journey not found" }, 404);
    }

    if (
      journeyRow.status !== "active" &&
      journeyRow.status !== "awaiting_verdict"
    ) {
      return c.json(
        { error: `Cannot submit petitions when Journey is ${journeyRow.status}.` },
        400
      );
    }

    const petition = parsed.data;

    if (
      petition.petitionType === "emergency_exit" &&
      journeyRow.intensity === "ironclad"
    ) {
      return c.json(
        {
          error:
            "Emergency exit petitions are disabled under Ironclad protocol. Complete your Journey or use the 15-minute outage failsafe.",
        },
        403
      );
    }

    const now = new Date();
    const nowIso = now.toISOString();

    if (petition.completedMilestoneIds.length > 0) {
      await deps.db
        .update(journeyMilestonesTable)
        .set({ isCompleted: true, completedAt: nowIso })
        .where(
          and(
            eq(journeyMilestonesTable.journeyId, journeyId),
            inArray(journeyMilestonesTable.id, petition.completedMilestoneIds)
          )
        );
    }

    const [settings] = await deps.db
      .select()
      .from(appSettingsTable)
      .where(eq(appSettingsTable.id, "default"))
      .limit(1);

    const journey = await loadJourneyWithMilestones(deps.db, journeyRow);

    const effectiveActivitySnapshot = settings?.shareActivityWithJudge
      ? petition.activitySnapshot ??
        (await buildRecentActivitySnapshot(
          deps.db,
          journeyId,
          journey.actualStart ?? journey.scheduledStart
        ))
      : undefined;

    const priorMsgRows = await deps.db
      .select()
      .from(courtroomMessagesTable)
      .where(eq(courtroomMessagesTable.journeyId, journeyId))
      .orderBy(asc(courtroomMessagesTable.createdAt));

    const leaseRows = await deps.db
      .select()
      .from(leasesTable)
      .where(eq(leasesTable.journeyId, journeyId));

    const ruleRows = await deps.db
      .select()
      .from(blockRulesTable)
      .where(eq(blockRulesTable.profileId, journey.blockProfileId));

    const userMsgRow = {
      id: randomUUID(),
      journeyId,
      role: "user",
      petitionType: petition.petitionType,
      content: petition.message,
      attachmentsJson: JSON.stringify(petition.attachments),
      activitySnapshotJson: effectiveActivitySnapshot
        ? JSON.stringify(effectiveActivitySnapshot)
        : null,
      verdictCardJson: null,
      leaseId: null,
      createdAt: nowIso,
    };
    await deps.db.insert(courtroomMessagesTable).values(userMsgRow);
    const userMessage = mapCourtroomMessageRow(userMsgRow);
    deps.wsHub.broadcast({ type: "courtroom_message", payload: userMessage });

    let verdictCard;
    try {
      verdictCard = await deps.judgeEngine.evaluatePetition({
        settings: settings!,
        journey,
        history: priorMsgRows.map(mapCourtroomMessageRow),
        leases: leaseRows.map(mapLeaseRow),
        profileRules: ruleRows.map(mapBlockRuleRow),
        petition,
        effectiveActivitySnapshot,
      });
    } catch (err) {
      if (err instanceof JudgeConfigurationError) {
        return c.json({ error: err.message, code: "AI_KEY_MISSING" }, 422);
      }
      return c.json(
        {
          error:
            err instanceof Error ? err.message : "AI Judge evaluation failed",
        },
        502
      );
    }

    let createdLease: Lease | null = null;
    const judgeTimestamp = new Date().toISOString();

    if (
      (petition.petitionType === "break" ||
        petition.petitionType === "exception") &&
      (verdictCard.outcome === "approved" || verdictCard.outcome === "partial") &&
      verdictCard.grantedLease
    ) {
      const spec = verdictCard.grantedLease;
      const leaseType =
        petition.petitionType === "break" ? "break" : "scoped_exception";
      const expiresAt = new Date(
        Date.now() + spec.durationMinutes * 60_000
      ).toISOString();
      const defaultMaxStrikes =
        INTENSITY_METADATA[journey.intensity].defaultMaxStrikes;

      const normalizedDomains = spec.allowedDomains
        .map(normalizeDomain)
        .filter(Boolean);

      const leaseRow = {
        id: randomUUID(),
        journeyId,
        type: leaseType,
        status: "active",
        allowedDomainsJson: JSON.stringify(normalizedDomains),
        allowedAppsJson: JSON.stringify(spec.allowedApps),
        allowedTopicScope:
          leaseType === "scoped_exception"
            ? spec.allowedTopicScope ?? petition.message.slice(0, 200)
            : null,
        blockShorts: leaseType === "scoped_exception" ? spec.blockShorts : false,
        hideRecommendationFeeds:
          leaseType === "scoped_exception" ? spec.hideRecommendationFeeds : false,
        durationMinutes: spec.durationMinutes,
        grantedAt: judgeTimestamp,
        expiresAt,
        revokedReason: null,
        violationStrikes: 0,
        maxStrikes: spec.maxStrikes ?? defaultMaxStrikes,
      };
      await deps.db.insert(leasesTable).values(leaseRow);
      createdLease = mapLeaseRow(leaseRow);
    }

    // Handle approved Emergency Exit
    if (
      petition.petitionType === "emergency_exit" &&
      verdictCard.outcome === "approved" &&
      verdictCard.allowEmergencyExit &&
      journey.intensity !== "ironclad"
    ) {
      await deps.db
        .update(journeysTable)
        .set({
          status: "forfeited",
          actualEnd: judgeTimestamp,
          disciplineScore: verdictCard.score,
        })
        .where(eq(journeysTable.id, journeyId));

      await deps.db
        .update(leasesTable)
        .set({ status: "expired" })
        .where(eq(leasesTable.journeyId, journeyId));
    }

    // Handle Final Verdict Hearing
    if (
      petition.petitionType === "final_hearing" &&
      verdictCard.outcome !== "needs_clarification" &&
      verdictCard.finalVerdict
    ) {
      const mustPassVerdict =
        journey.requireVerdictToUnlock || journey.intensity === "ironclad";
      const shouldUnlock = mustPassVerdict
        ? verdictCard.finalVerdict.unlocked
        : true;

      const finalSummary = {
        ...verdictCard.finalVerdict,
        unlocked: shouldUnlock,
      };

      await deps.db
        .update(journeysTable)
        .set({
          status: shouldUnlock ? "completed" : "awaiting_verdict",
          actualEnd: shouldUnlock ? judgeTimestamp : null,
          disciplineScore: finalSummary.disciplineScore,
          finalVerdictJson: JSON.stringify(finalSummary),
        })
        .where(eq(journeysTable.id, journeyId));

      if (shouldUnlock) {
        await deps.db
          .update(leasesTable)
          .set({ status: "expired" })
          .where(eq(leasesTable.journeyId, journeyId));
      }
    }

    const judgeMsgRow = {
      id: randomUUID(),
      journeyId,
      role: "judge",
      petitionType: petition.petitionType,
      content:
        verdictCard.outcome === "needs_clarification" &&
        verdictCard.followUpQuestions.length > 0
          ? `${verdictCard.reasoning}\n\n${verdictCard.followUpQuestions
              .map((q, i) => `${i + 1}. ${q}`)
              .join("\n")}`
          : verdictCard.reasoning,
      attachmentsJson: "[]",
      activitySnapshotJson: null,
      verdictCardJson: JSON.stringify(verdictCard),
      leaseId: createdLease?.id ?? null,
      createdAt: judgeTimestamp,
    };

    await deps.db.insert(courtroomMessagesTable).values(judgeMsgRow);
    const judgeMessage = mapCourtroomMessageRow(judgeMsgRow);
    deps.wsHub.broadcast({ type: "courtroom_message", payload: judgeMessage });

    const [updatedJourneyRow] = await deps.db
      .select()
      .from(journeysTable)
      .where(eq(journeysTable.id, journeyId));
    const updatedJourney = await loadJourneyWithMilestones(
      deps.db,
      updatedJourneyRow!
    );

    await deps.broadcastState();

    return c.json({
      userMessage,
      judgeMessage,
      createdLease,
      journey: updatedJourney,
    });
  });

  router.post("/leases/:id/surrender", async (c) => {
    const leaseId = c.req.param("id");
    const [lease] = await deps.db
      .select()
      .from(leasesTable)
      .where(eq(leasesTable.id, leaseId))
      .limit(1);

    if (!lease) {
      return c.json({ error: "Lease not found" }, 404);
    }

    await deps.db
      .update(leasesTable)
      .set({
        status: "expired",
        revokedReason: "Surrendered early by user",
      })
      .where(eq(leasesTable.id, leaseId));

    const [updated] = await deps.db
      .select()
      .from(leasesTable)
      .where(eq(leasesTable.id, leaseId));

    await deps.broadcastState();
    return c.json(mapLeaseRow(updated!));
  });

  router.post("/leases/audit-page", async (c) => {
    const body = await c.req.json();
    const parsed = PageAuditRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: "Invalid audit payload", details: parsed.error.flatten() }, 400);
    }

    const page = parsed.data;
    const now = new Date();
    const cleanHost = normalizeDomain(page.domain || page.url);
    const state = await computeEnforcementState(deps.db, deps.tracker, now);

    if (!state.isBlockingActive || !state.activeJourney) {
      const resp: PageAuditResponse = {
        allowed: true,
        action: "allow",
        reason: "No active blocking Journey.",
        matchedLeaseId: null,
        hideRecommendationFeeds: false,
        remainingSeconds: null,
        violationStrikes: null,
        maxStrikes: null,
        cached: true,
      };
      return c.json(resp);
    }

    // 1. Check exact/subdomain Standing Allowances
    if (state.standingAllowedDomains.some((allow) => domainMatches(cleanHost, allow))) {
      const resp: PageAuditResponse = {
        allowed: true,
        action: "allow",
        reason: "Permitted by standing allowance.",
        matchedLeaseId: null,
        hideRecommendationFeeds: false,
        remainingSeconds: null,
        violationStrikes: null,
        maxStrikes: null,
        cached: true,
      };
      return c.json(resp);
    }

    // 2. Check if this domain is covered by an active Lease
    const matchingLease = state.activeLeases.find((lease) =>
      lease.allowedDomains.some((d) => domainMatches(cleanHost, d))
    );

    if (!matchingLease) {
      const isBlockedInProfile = state.effectiveBlockedDomains.some((d) =>
        domainMatches(cleanHost, d)
      );
      if (!isBlockedInProfile) {
        const resp: PageAuditResponse = {
          allowed: true,
          action: "allow",
          reason: "Domain is not on the block list.",
          matchedLeaseId: null,
          hideRecommendationFeeds: false,
          remainingSeconds: null,
          violationStrikes: null,
          maxStrikes: null,
          cached: true,
        };
        return c.json(resp);
      }

      const resp: PageAuditResponse = {
        allowed: false,
        action: "block_no_active_lease",
        reason: `${cleanHost} is locked during "${state.activeJourney.title}". Petition Judif for a break or scoped exception.`,
        matchedLeaseId: null,
        hideRecommendationFeeds: true,
        remainingSeconds: null,
        violationStrikes: null,
        maxStrikes: null,
        cached: true,
      };
      return c.json(resp);
    }

    const remainingSeconds = Math.max(
      0,
      Math.round(
        (new Date(matchingLease.expiresAt).getTime() - now.getTime()) / 1000
      )
    );

    // 3. Break leases allow unrestricted browsing on the leased domain
    if (matchingLease.type === "break") {
      const resp: PageAuditResponse = {
        allowed: true,
        action: "allow",
        reason: "Approved earned break lease active.",
        matchedLeaseId: matchingLease.id,
        hideRecommendationFeeds: false,
        remainingSeconds,
        violationStrikes: matchingLease.violationStrikes,
        maxStrikes: matchingLease.maxStrikes,
        cached: true,
      };
      return c.json(resp);
    }

    // 4. Scoped Exception Lease enforcement
    const isShortsUrl =
      page.isShorts || page.url.toLowerCase().includes("/shorts/");
    if (matchingLease.blockShorts && isShortsUrl) {
      const resp: PageAuditResponse = {
        allowed: false,
        action: "block_shorts_forbidden",
        reason:
          "Short-form feeds (/shorts) are hard-blocked under a Scoped Exception Lease.",
        matchedLeaseId: matchingLease.id,
        hideRecommendationFeeds: matchingLease.hideRecommendationFeeds,
        remainingSeconds,
        violationStrikes: matchingLease.violationStrikes,
        maxStrikes: matchingLease.maxStrikes,
        cached: true,
      };
      return c.json(resp);
    }

    if (isBareSearchLandingPage(page.url)) {
      const resp: PageAuditResponse = {
        allowed: true,
        action: "allow",
        reason:
          "Search entry landing page allowed under scoped lease (recommendation feeds hidden).",
        matchedLeaseId: matchingLease.id,
        hideRecommendationFeeds: matchingLease.hideRecommendationFeeds,
        remainingSeconds,
        violationStrikes: matchingLease.violationStrikes,
        maxStrikes: matchingLease.maxStrikes,
        cached: true,
      };
      return c.json(resp);
    }

    const cacheKey = computeAuditCacheKey(page.url, page.videoTitle);
    const [cachedAudit] = await deps.db
      .select()
      .from(leaseAuditEventsTable)
      .where(
        and(
          eq(leaseAuditEventsTable.leaseId, matchingLease.id),
          eq(leaseAuditEventsTable.cacheKey, cacheKey)
        )
      )
      .limit(1);

    if (cachedAudit) {
      const resp: PageAuditResponse = {
        allowed: cachedAudit.allowed,
        action: cachedAudit.allowed ? "allow" : "objection_scope_violation",
        reason: cachedAudit.reason,
        matchedLeaseId: matchingLease.id,
        hideRecommendationFeeds: matchingLease.hideRecommendationFeeds,
        remainingSeconds,
        violationStrikes: matchingLease.violationStrikes,
        maxStrikes: matchingLease.maxStrikes,
        cached: true,
      };
      return c.json(resp);
    }

    const [settings] = await deps.db
      .select()
      .from(appSettingsTable)
      .where(eq(appSettingsTable.id, "default"))
      .limit(1);

    let classification;
    try {
      classification = await deps.judgeEngine.classifyPageScope({
        settings: settings!,
        journey: state.activeJourney,
        lease: matchingLease,
        page,
      });
    } catch (err) {
      if (err instanceof JudgeConfigurationError) {
        return c.json({ error: err.message, code: "AI_KEY_MISSING" }, 422);
      }
      return c.json({ error: "Fast page scope audit failed" }, 502);
    }

    await deps.db.insert(leaseAuditEventsTable).values({
      id: randomUUID(),
      leaseId: matchingLease.id,
      cacheKey,
      url: page.url,
      pageTitle: page.videoTitle ?? page.pageTitle,
      channelOrMeta: page.channelName ?? "",
      allowed: classification.allowed,
      reason: classification.reason,
      checkedAt: now.toISOString(),
    });

    if (classification.allowed) {
      const resp: PageAuditResponse = {
        allowed: true,
        action: "allow",
        reason: classification.reason,
        matchedLeaseId: matchingLease.id,
        hideRecommendationFeeds: matchingLease.hideRecommendationFeeds,
        remainingSeconds,
        violationStrikes: matchingLease.violationStrikes,
        maxStrikes: matchingLease.maxStrikes,
        cached: false,
      };
      return c.json(resp);
    }

    // Violation strikes
    const nextStrikes = matchingLease.violationStrikes + 1;
    const leaseRevoked = nextStrikes >= matchingLease.maxStrikes;

    await deps.db
      .update(leasesTable)
      .set({
        violationStrikes: nextStrikes,
        status: leaseRevoked ? "revoked" : "active",
        revokedReason: leaseRevoked
          ? `Revoked after reaching ${nextStrikes}/${matchingLease.maxStrikes} scope violation strikes.`
          : null,
      })
      .where(eq(leasesTable.id, matchingLease.id));

    deps.wsHub.broadcast({
      type: "lease_violation",
      payload: {
        leaseId: matchingLease.id,
        journeyId: state.activeJourney.id,
        url: page.url,
        title: page.videoTitle ?? page.pageTitle,
        reason: classification.reason,
        violationStrikes: nextStrikes,
        maxStrikes: matchingLease.maxStrikes,
        leaseRevoked,
      },
    });

    await deps.broadcastState();

    const resp: PageAuditResponse = {
      allowed: false,
      action: "objection_scope_violation",
      reason: leaseRevoked
        ? `OBJECTION (${nextStrikes}/${matchingLease.maxStrikes} strikes — Lease Revoked): ${classification.reason}`
        : `OBJECTION (Strike ${nextStrikes}/${matchingLease.maxStrikes}): ${classification.reason}`,
      matchedLeaseId: matchingLease.id,
      hideRecommendationFeeds: true,
      remainingSeconds: leaseRevoked ? 0 : remainingSeconds,
      violationStrikes: nextStrikes,
      maxStrikes: matchingLease.maxStrikes,
      cached: false,
    };
    return c.json(resp);
  });

  return router;
}

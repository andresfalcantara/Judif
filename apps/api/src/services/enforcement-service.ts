import { asc, desc, eq, inArray } from "drizzle-orm";
import {
  domainMatches,
  normalizeDomain,
  type ActivitySnapshot,
  type DisciplineAnalytics,
  type EnforcementState,
  type ExtensionHeartbeatRequest,
  type Journey,
  type Lease,
} from "@judif/shared";
import type { JudifDb } from "../db/client.js";
import {
  activityLogsTable,
  appSettingsTable,
  blockRulesTable,
  courtroomMessagesTable,
  journeyMilestonesTable,
  journeysTable,
  leasesTable,
} from "../db/schema.js";
import {
  mapBlockRuleRow,
  mapJourneyRow,
  mapLeaseRow,
  mapMilestoneRow,
} from "./mappers.js";

const EXTENSION_HEARTBEAT_TTL_MS = 12_000;

export class RuntimeTracker {
  lastHeartbeatAt: Date | null = null;
  lastHeartbeatMeta: ExtensionHeartbeatRequest | null = null;

  recordHeartbeat(payload: ExtensionHeartbeatRequest): void {
    this.lastHeartbeatAt = new Date();
    this.lastHeartbeatMeta = payload;
  }

  isExtensionConnected(now = new Date()): boolean {
    if (!this.lastHeartbeatAt) return false;
    return now.getTime() - this.lastHeartbeatAt.getTime() <= EXTENSION_HEARTBEAT_TTL_MS;
  }
}

export async function loadJourneyWithMilestones(
  db: JudifDb,
  journeyRow: typeof journeysTable.$inferSelect
): Promise<Journey> {
  const milestoneRows = await db
    .select()
    .from(journeyMilestonesTable)
    .where(eq(journeyMilestonesTable.journeyId, journeyRow.id))
    .orderBy(asc(journeyMilestonesTable.sortOrder));
  return mapJourneyRow(journeyRow, milestoneRows.map(mapMilestoneRow));
}

/**
 * Computes the authoritative EnforcementState pushed to the Desktop Enforcer, React UI, and Chromium Browser Extension.
 */
export async function computeEnforcementState(
  db: JudifDb,
  tracker: RuntimeTracker,
  now = new Date()
): Promise<EnforcementState> {
  const [settingsRow] = await db
    .select()
    .from(appSettingsTable)
    .where(eq(appSettingsTable.id, "default"))
    .limit(1);

  // An active journey OR a journey awaiting_verdict that requires passing verdict to unlock keeps blocking active
  const enforcingRows = await db
    .select()
    .from(journeysTable)
    .where(inArray(journeysTable.status, ["active", "awaiting_verdict"]))
    .orderBy(desc(journeysTable.createdAt));

  const primaryRow = enforcingRows[0] ?? null;
  const activeJourney = primaryRow ? await loadJourneyWithMilestones(db, primaryRow) : null;

  const isBlockingActive =
    activeJourney !== null &&
    (activeJourney.status === "active" ||
      activeJourney.status === "awaiting_verdict");

  const scheduledRows = await db
    .select()
    .from(journeysTable)
    .where(eq(journeysTable.status, "scheduled"))
    .orderBy(asc(journeysTable.scheduledStart))
    .limit(1);
  const upcomingJourney = scheduledRows[0]
    ? await loadJourneyWithMilestones(db, scheduledRows[0])
    : null;

  let activeLeases: Lease[] = [];
  let effectiveBlockedDomains: string[] = [];
  let effectiveBlockedApps: string[] = [];
  let standingAllowedDomains: string[] = [];
  let standingAllowedApps: string[] = [];

  if (activeJourney) {
    const leaseRows = await db
      .select()
      .from(leasesTable)
      .where(eq(leasesTable.journeyId, activeJourney.id));

    activeLeases = leaseRows
      .map(mapLeaseRow)
      .filter(
        (l) =>
          l.status === "active" && new Date(l.expiresAt).getTime() > now.getTime()
      );

    const ruleRows = await db
      .select()
      .from(blockRulesTable)
      .where(eq(blockRulesTable.profileId, activeJourney.blockProfileId));

    const enabledRules = ruleRows.map(mapBlockRuleRow).filter((r) => r.isEnabled);

    standingAllowedDomains = enabledRules
      .filter(
        (r) =>
          r.kind === "allowance" &&
          r.pattern.includes(".") &&
          !r.pattern.toLowerCase().endsWith(".exe")
      )
      .map((r) => normalizeDomain(r.pattern));

    standingAllowedApps = enabledRules
      .filter(
        (r) =>
          r.kind === "allowance" &&
          (!r.pattern.includes(".") || r.pattern.toLowerCase().endsWith(".exe"))
      )
      .map((r) => r.pattern.toLowerCase());

    if (isBlockingActive) {
      const leasedDomains = activeLeases.flatMap((l) =>
        l.allowedDomains.map(normalizeDomain)
      );
      const leasedApps = activeLeases.flatMap((l) =>
        l.allowedApps.map((a) => a.toLowerCase())
      );

      effectiveBlockedDomains = enabledRules
        .filter((r) => r.kind === "domain")
        .map((r) => normalizeDomain(r.pattern))
        .filter(
          (domain) =>
            !leasedDomains.some(
              (leased) => domainMatches(domain, leased) || domainMatches(leased, domain)
            )
        );

      effectiveBlockedApps = enabledRules
        .filter((r) => r.kind === "app")
        .map((r) => r.pattern)
        .filter((app) => {
          const lower = app.toLowerCase();
          return !standingAllowedApps.includes(lower) && !leasedApps.includes(lower);
        });
    }
  }

  return {
    isBlockingActive,
    activeJourney,
    upcomingJourney,
    activeLeases,
    effectiveBlockedDomains: Array.from(new Set(effectiveBlockedDomains)),
    effectiveBlockedApps: Array.from(new Set(effectiveBlockedApps)),
    standingAllowedDomains: Array.from(new Set(standingAllowedDomains)),
    standingAllowedApps: Array.from(new Set(standingAllowedApps)),
    extensionConnected: tracker.isExtensionConnected(now),
    lastExtensionHeartbeatAt: tracker.lastHeartbeatAt
      ? tracker.lastHeartbeatAt.toISOString()
      : null,
    unprotectedBrowserGuard: settingsRow?.unprotectedBrowserGuard ?? true,
    serverTime: now.toISOString(),
  };
}

/**
 * Builds an aggregated local work-app & idle-time snapshot for a Journey since the last approved break (or journey start).
 */
export async function buildRecentActivitySnapshot(
  db: JudifDb,
  journeyId: string,
  journeyStartIso: string
): Promise<ActivitySnapshot | undefined> {
  const logs = await db
    .select()
    .from(activityLogsTable)
    .where(eq(activityLogsTable.journeyId, journeyId));

  if (logs.length === 0) return undefined;

  let activeWorkSeconds = 0;
  let idleSeconds = 0;
  const byApp = new Map<string, { seconds: number; windowTitleSample: string }>();

  for (const entry of logs) {
    if (entry.isIdle) {
      idleSeconds += entry.seconds;
    } else {
      activeWorkSeconds += entry.seconds;
      const prev = byApp.get(entry.appName);
      byApp.set(entry.appName, {
        seconds: (prev?.seconds ?? 0) + entry.seconds,
        windowTitleSample: entry.windowTitle || prev?.windowTitleSample || "",
      });
    }
  }

  const topApps = Array.from(byApp.entries())
    .map(([appName, info]) => ({
      appName,
      windowTitleSample: info.windowTitleSample,
      seconds: info.seconds,
    }))
    .sort((a, b) => b.seconds - a.seconds)
    .slice(0, 8);

  return {
    windowStart: journeyStartIso,
    windowEnd: new Date().toISOString(),
    activeWorkSeconds,
    idleSeconds,
    topApps,
  };
}

/**
 * Computes Discipline Record analytics across all Journeys, Leases, and Courtroom rulings.
 */
export async function computeDisciplineAnalytics(
  db: JudifDb
): Promise<DisciplineAnalytics> {
  const journeyRows = await db
    .select()
    .from(journeysTable)
    .orderBy(asc(journeysTable.createdAt));

  const leaseRows = await db.select().from(leasesTable);
  const messageRows = await db.select().from(courtroomMessagesTable);

  const completedJourneys = journeyRows.filter((j) => j.status === "completed");
  const forfeitedJourneys = journeyRows.filter((j) => j.status === "forfeited");

  const scoredJourneys = journeyRows.filter(
    (j) => typeof j.disciplineScore === "number"
  );
  const averageDisciplineScore =
    scoredJourneys.length > 0
      ? Math.round(
          (scoredJourneys.reduce((acc, j) => acc + (j.disciplineScore ?? 0), 0) /
            scoredJourneys.length) *
            10
        ) / 10
      : 0;

  let currentAcquittedStreak = 0;
  let bestAcquittedStreak = 0;
  for (const j of journeyRows) {
    if (j.status === "completed" && (j.disciplineScore ?? 0) >= 70) {
      currentAcquittedStreak += 1;
      if (currentAcquittedStreak > bestAcquittedStreak) {
        bestAcquittedStreak = currentAcquittedStreak;
      }
    } else if (j.status === "completed" || j.status === "forfeited") {
      currentAcquittedStreak = 0;
    }
  }

  let totalFocusMinutes = 0;
  const recentHistory = [...journeyRows]
    .reverse()
    .slice(0, 20)
    .map((j) => {
      const startMs = new Date(j.actualStart ?? j.scheduledStart).getTime();
      const endMs = j.actualEnd
        ? new Date(j.actualEnd).getTime()
        : j.status === "active"
          ? Date.now()
          : startMs;
      const mins = Math.max(0, Math.round((endMs - startMs) / 60_000));
      return {
        journeyId: j.id,
        title: j.title,
        date: j.actualStart ?? j.scheduledStart,
        status: j.status as DisciplineAnalytics["recentHistory"][number]["status"],
        disciplineScore: j.disciplineScore ?? null,
        focusMinutes: mins,
      };
    });

  for (const j of journeyRows) {
    if (j.actualStart) {
      const startMs = new Date(j.actualStart).getTime();
      const endMs = j.actualEnd ? new Date(j.actualEnd).getTime() : Date.now();
      totalFocusMinutes += Math.max(0, Math.round((endMs - startMs) / 60_000));
    }
  }

  const totalBreakMinutes = leaseRows
    .filter((l) => l.type === "break")
    .reduce((acc, l) => acc + l.durationMinutes, 0);

  const totalViolationStrikes = leaseRows.reduce(
    (acc, l) => acc + l.violationStrikes,
    0
  );

  const judgeVerdictMessages = messageRows.filter(
    (m) => m.role === "judge" && m.verdictCardJson !== null
  );
  let totalPetitions = 0;
  let approvedPetitions = 0;
  for (const m of judgeVerdictMessages) {
    try {
      const card = JSON.parse(m.verdictCardJson!);
      if (card.outcome !== "needs_clarification") {
        totalPetitions += 1;
        if (card.outcome === "approved" || card.outcome === "partial") {
          approvedPetitions += 1;
        }
      }
    } catch {
      
    }
  }

  const petitionApprovalRate =
    totalPetitions > 0
      ? Math.round((approvedPetitions / totalPetitions) * 1000) / 10
      : 0;

  return {
    totalJourneys: journeyRows.length,
    completedJourneys: completedJourneys.length,
    forfeitedJourneys: forfeitedJourneys.length,
    averageDisciplineScore,
    currentAcquittedStreak,
    bestAcquittedStreak,
    totalFocusMinutes,
    totalBreakMinutes,
    totalPetitions,
    approvedPetitions,
    petitionApprovalRate,
    totalViolationStrikes,
    recentHistory,
  };
}

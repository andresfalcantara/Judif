import { Hono } from "hono";
import { desc, eq, inArray } from "drizzle-orm";
import { randomBytes, randomUUID } from "node:crypto";
import {
  IroncladFailsafeVerifySchema,
  JourneyCreateSchema,
  type JudgeIntensity,
} from "@judif/shared";
import {
  appSettingsTable,
  blockProfilesTable,
  courtroomMessagesTable,
  ironcladChallengesTable,
  journeyMilestonesTable,
  journeysTable,
  leasesTable,
} from "../db/schema.js";
import { loadJourneyWithMilestones } from "../services/enforcement-service.js";
import { mapCourtroomMessageRow } from "../services/mappers.js";
import type { AppDependencies } from "../types.js";

const IRONCLAD_WAIT_SECONDS = 15 * 60;

function generateJudicialFailsafePassage(): string {
  const token = randomBytes(18).toString("hex").toUpperCase();
  return `I ACKNOWLEDGE THAT I AM INVOKING THE EMERGENCY OUTAGE FAILSAFE AND FORFEITING THIS IRONCLAD DOCKET RECORD [${token.slice(0, 12)}-${token.slice(12, 24)}-${token.slice(24, 36)}] UNDER FULL PERSONAL ACCOUNTABILITY.`;
}

export function createJourneysRouter(deps: AppDependencies): Hono {
  const router = new Hono();

  router.get("/", async (c) => {
    const rows = await deps.db
      .select()
      .from(journeysTable)
      .orderBy(desc(journeysTable.createdAt))
      .limit(50);

    const journeys = await Promise.all(
      rows.map((row) => loadJourneyWithMilestones(deps.db, row))
    );
    return c.json(journeys);
  });

  router.get("/:id", async (c) => {
    const id = c.req.param("id");
    const [row] = await deps.db
      .select()
      .from(journeysTable)
      .where(eq(journeysTable.id, id))
      .limit(1);

    if (!row) {
      return c.json({ error: "Journey not found" }, 404);
    }
    return c.json(await loadJourneyWithMilestones(deps.db, row));
  });

  router.post("/", async (c) => {
    const body = await c.req.json();
    const parsed = JourneyCreateSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: "Invalid journey payload", details: parsed.error.flatten() }, 400);
    }

    const input = parsed.data;
    const now = new Date();
    const nowIso = now.toISOString();

    const [settings] = await deps.db
      .select()
      .from(appSettingsTable)
      .where(eq(appSettingsTable.id, "default"))
      .limit(1);

    let profileId = input.blockProfileId;
    if (!profileId) {
      const [defaultProfile] = await deps.db
        .select()
        .from(blockProfilesTable)
        .where(eq(blockProfilesTable.isDefault, true))
        .limit(1);
      profileId = defaultProfile?.id;
    }
    if (!profileId) {
      return c.json({ error: "Block profile not found" }, 404);
    }

    const intensity = (input.intensity ??
      settings?.defaultIntensity ??
      "balanced") as JudgeIntensity;

    let scheduledStart: Date;
    let scheduledEnd: Date;
    let shouldActivateImmediately = false;

    if (input.mode === "instant") {
      const activeBlocking = await deps.db
        .select()
        .from(journeysTable)
        .where(inArray(journeysTable.status, ["active", "awaiting_verdict"]));
      if (activeBlocking.length > 0) {
        return c.json(
          { error: "There is already an active Journey in session." },
          409
        );
      }

      const durationMins = input.durationMinutes ?? 90;
      scheduledStart = now;
      scheduledEnd = new Date(now.getTime() + durationMins * 60_000);
      shouldActivateImmediately = true;
    } else {
      if (!input.scheduledStart || !input.scheduledEnd) {
        return c.json(
          {
            error:
              "Scheduled Journeys require both scheduledStart and scheduledEnd ISO timestamps.",
          },
          400
        );
      }
      scheduledStart = new Date(input.scheduledStart);
      scheduledEnd = new Date(input.scheduledEnd);
      if (scheduledEnd.getTime() <= scheduledStart.getTime()) {
        return c.json(
          { error: "scheduledEnd must be after scheduledStart." },
          400
        );
      }

      const activeBlocking = await deps.db
        .select()
        .from(journeysTable)
        .where(inArray(journeysTable.status, ["active", "awaiting_verdict"]));
      if (
        scheduledStart.getTime() <= now.getTime() &&
        activeBlocking.length === 0
      ) {
        shouldActivateImmediately = true;
      }
    }

    const journeyId = randomUUID();
    const requireVerdictToUnlock =
      input.requireVerdictToUnlock ?? intensity === "ironclad";

    const journeyRow = {
      id: journeyId,
      title: input.title.trim(),
      description: input.description.trim(),
      mode: input.mode,
      status: shouldActivateImmediately ? "active" : "scheduled",
      intensity,
      requireVerdictToUnlock,
      blockProfileId: profileId,
      scheduledStart: scheduledStart.toISOString(),
      scheduledEnd: scheduledEnd.toISOString(),
      actualStart: shouldActivateImmediately ? nowIso : null,
      actualEnd: null,
      disciplineScore: null,
      finalVerdictJson: null,
      createdAt: nowIso,
    };

    await deps.db.insert(journeysTable).values(journeyRow);

    if (input.milestones.length > 0) {
      await deps.db.insert(journeyMilestonesTable).values(
        input.milestones.map((m, idx) => ({
          id: randomUUID(),
          journeyId,
          title: m.title.trim(),
          isCompleted: false,
          sortOrder: idx,
          carriedOverFromId: m.carriedOverFromId ?? null,
          completedAt: null,
        }))
      );
    }

    const openingText = shouldActivateImmediately
      ? `Docket opened: "${journeyRow.title}" is now ACTIVE under ${intensity.toUpperCase()} protocol. Distractions are locked. Present concrete evidence here whenever requesting a break or scoped exception.`
      : `Docket scheduled: "${journeyRow.title}" will automatically activate at ${journeyRow.scheduledStart} under ${intensity.toUpperCase()} protocol.`;

    const sysMsg = {
      id: randomUUID(),
      journeyId,
      role: "system",
      petitionType: "check_in",
      content: openingText,
      attachmentsJson: "[]",
      activitySnapshotJson: null,
      verdictCardJson: null,
      leaseId: null,
      createdAt: nowIso,
    };
    await deps.db.insert(courtroomMessagesTable).values(sysMsg);

    const fullJourney = await loadJourneyWithMilestones(deps.db, journeyRow);
    await deps.broadcastState();
    return c.json(fullJourney, 201);
  });

  router.post("/:id/start", async (c) => {
    const id = c.req.param("id");
    const [row] = await deps.db
      .select()
      .from(journeysTable)
      .where(eq(journeysTable.id, id))
      .limit(1);

    if (!row) {
      return c.json({ error: "Journey not found" }, 404);
    }
    if (row.status !== "scheduled") {
      return c.json({ error: "Only scheduled Journeys can be manually started." }, 400);
    }

    const activeBlocking = await deps.db
      .select()
      .from(journeysTable)
      .where(inArray(journeysTable.status, ["active", "awaiting_verdict"]));
    if (activeBlocking.length > 0) {
      return c.json({ error: "Another Journey is already active." }, 409);
    }

    const now = new Date();
    const nowIso = now.toISOString();
    const originalDurationMs = Math.max(
      15 * 60_000,
      new Date(row.scheduledEnd).getTime() - new Date(row.scheduledStart).getTime()
    );
    const nextEnd =
      new Date(row.scheduledEnd).getTime() > now.getTime()
        ? row.scheduledEnd
        : new Date(now.getTime() + originalDurationMs).toISOString();

    await deps.db
      .update(journeysTable)
      .set({
        status: "active",
        actualStart: nowIso,
        scheduledEnd: nextEnd,
      })
      .where(eq(journeysTable.id, id));

    const [updated] = await deps.db
      .select()
      .from(journeysTable)
      .where(eq(journeysTable.id, id));

    await deps.broadcastState();
    return c.json(await loadJourneyWithMilestones(deps.db, updated!));
  });

  router.patch("/:id/milestones/:milestoneId", async (c) => {
    const journeyId = c.req.param("id");
    const milestoneId = c.req.param("milestoneId");
    const body = (await c.req.json().catch(() => ({}))) as {
      isCompleted?: boolean;
    };

    const [milestone] = await deps.db
      .select()
      .from(journeyMilestonesTable)
      .where(eq(journeyMilestonesTable.id, milestoneId))
      .limit(1);

    if (!milestone || milestone.journeyId !== journeyId) {
      return c.json({ error: "Milestone not found" }, 404);
    }

    const nextCompleted =
      typeof body.isCompleted === "boolean"
        ? body.isCompleted
        : !milestone.isCompleted;

    await deps.db
      .update(journeyMilestonesTable)
      .set({
        isCompleted: nextCompleted,
        completedAt: nextCompleted ? new Date().toISOString() : null,
      })
      .where(eq(journeyMilestonesTable.id, milestoneId));

    const [journeyRow] = await deps.db
      .select()
      .from(journeysTable)
      .where(eq(journeysTable.id, journeyId));

    await deps.broadcastState();
    return c.json(await loadJourneyWithMilestones(deps.db, journeyRow!));
  });

  router.post("/:id/request-final-hearing", async (c) => {
    const id = c.req.param("id");
    const [row] = await deps.db
      .select()
      .from(journeysTable)
      .where(eq(journeysTable.id, id))
      .limit(1);

    if (!row) {
      return c.json({ error: "Journey not found" }, 404);
    }
    if (row.status !== "active") {
      return c.json({ error: "Journey is not currently active" }, 400);
    }

    const nowIso = new Date().toISOString();
    await deps.db
      .update(journeysTable)
      .set({ status: "awaiting_verdict" })
      .where(eq(journeysTable.id, id));

    await deps.db
      .update(leasesTable)
      .set({ status: "expired" })
      .where(eq(leasesTable.journeyId, id));

    const sysMsg = {
      id: randomUUID(),
      journeyId: id,
      role: "system",
      petitionType: "final_hearing",
      content:
        "Early completion claimed. Present your Final Verdict Hearing evidence so Judif can grade and close this Journey.",
      attachmentsJson: "[]",
      activitySnapshotJson: null,
      verdictCardJson: null,
      leaseId: null,
      createdAt: nowIso,
    };
    await deps.db.insert(courtroomMessagesTable).values(sysMsg);
    deps.wsHub.broadcast({
      type: "courtroom_message",
      payload: mapCourtroomMessageRow(sysMsg),
    });

    const [updated] = await deps.db
      .select()
      .from(journeysTable)
      .where(eq(journeysTable.id, id));
    await deps.broadcastState();
    return c.json(await loadJourneyWithMilestones(deps.db, updated!));
  });

  router.post("/:id/forfeit-lenient", async (c) => {
    const id = c.req.param("id");
    const [row] = await deps.db
      .select()
      .from(journeysTable)
      .where(eq(journeysTable.id, id))
      .limit(1);

    if (!row) {
      return c.json({ error: "Journey not found" }, 404);
    }
    if (row.status !== "active" && row.status !== "awaiting_verdict") {
      return c.json({ error: "Journey is not active" }, 400);
    }
    if (row.intensity !== "lenient") {
      return c.json(
        {
          error:
            row.intensity === "balanced"
              ? "Direct forfeit is disabled on Balanced intensity. Submit an Emergency Exit petition to Judif in The Courtroom."
              : "Direct forfeit is locked under Ironclad intensity.",
        },
        403
      );
    }

    const nowIso = new Date().toISOString();
    await deps.db
      .update(journeysTable)
      .set({
        status: "forfeited",
        actualEnd: nowIso,
        disciplineScore: 20,
      })
      .where(eq(journeysTable.id, id));

    await deps.db
      .update(leasesTable)
      .set({ status: "expired" })
      .where(eq(leasesTable.journeyId, id));

    const [updated] = await deps.db
      .select()
      .from(journeysTable)
      .where(eq(journeysTable.id, id));
    await deps.broadcastState();
    return c.json(await loadJourneyWithMilestones(deps.db, updated!));
  });

  router.post("/:id/failsafe/challenge", async (c) => {
    const id = c.req.param("id");
    const [row] = await deps.db
      .select()
      .from(journeysTable)
      .where(eq(journeysTable.id, id))
      .limit(1);

    if (!row || (row.status !== "active" && row.status !== "awaiting_verdict")) {
      return c.json({ error: "Active Journey not found" }, 404);
    }

    const now = new Date();
    const unlocksAt = new Date(now.getTime() + IRONCLAD_WAIT_SECONDS * 1000);
    const challengeId = randomUUID();
    const passageToType = generateJudicialFailsafePassage();

    await deps.db.insert(ironcladChallengesTable).values({
      id: challengeId,
      journeyId: id,
      unlocksAt: unlocksAt.toISOString(),
      passageToType,
      consumed: false,
      createdAt: now.toISOString(),
    });

    return c.json({
      challengeId,
      journeyId: id,
      unlocksAt: unlocksAt.toISOString(),
      waitSeconds: IRONCLAD_WAIT_SECONDS,
      passageToType,
    });
  });

  router.post("/:id/failsafe/verify", async (c) => {
    const id = c.req.param("id");
    const body = await c.req.json();
    const parsed = IroncladFailsafeVerifySchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: "Invalid verification payload" }, 400);
    }

    const [challenge] = await deps.db
      .select()
      .from(ironcladChallengesTable)
      .where(eq(ironcladChallengesTable.id, parsed.data.challengeId))
      .limit(1);

    if (!challenge || challenge.journeyId !== id || challenge.consumed) {
      return c.json({ error: "Failsafe challenge not found or already used" }, 404);
    }

    const isDevBypass =
      process.env.JUDIF_DEV_UNLOCK === "1" &&
      parsed.data.devUnlockToken === "DEV_UNLOCK";

    const now = new Date();
    if (!isDevBypass && now.getTime() < new Date(challenge.unlocksAt).getTime()) {
      const remaining = Math.ceil(
        (new Date(challenge.unlocksAt).getTime() - now.getTime()) / 1000
      );
      return c.json(
        {
          error: `Cooldown still active. Wait ${remaining} more seconds before submitting the failsafe passage.`,
          remainingSeconds: remaining,
        },
        403
      );
    }

    if (!isDevBypass && parsed.data.typedPassage !== challenge.passageToType) {
      return c.json(
        {
          error: "Passage does not match character-for-character.",
        },
        400
      );
    }

    const nowIso = now.toISOString();
    await deps.db
      .update(ironcladChallengesTable)
      .set({ consumed: true })
      .where(eq(ironcladChallengesTable.id, challenge.id));

    await deps.db
      .update(journeysTable)
      .set({
        status: "forfeited",
        actualEnd: nowIso,
        disciplineScore: 0,
      })
      .where(eq(journeysTable.id, id));

    await deps.db
      .update(leasesTable)
      .set({ status: "expired" })
      .where(eq(leasesTable.journeyId, id));

    const [updated] = await deps.db
      .select()
      .from(journeysTable)
      .where(eq(journeysTable.id, id));
    await deps.broadcastState();
    return c.json(await loadJourneyWithMilestones(deps.db, updated!));
  });

  router.post("/:id/rollover", async (c) => {
    const id = c.req.param("id");
    const body = (await c.req.json().catch(() => ({}))) as {
      title?: string;
      scheduledStart?: string;
      scheduledEnd?: string;
    };
    const [sourceRow] = await deps.db
      .select()
      .from(journeysTable)
      .where(eq(journeysTable.id, id))
      .limit(1);

    if (!sourceRow) {
      return c.json({ error: "Source Journey not found" }, 404);
    }

    const sourceJourney = await loadJourneyWithMilestones(deps.db, sourceRow);
    const unfinished = sourceJourney.milestones.filter((m) => !m.isCompleted);
    const recommendedExtras: string[] =
      sourceJourney.finalVerdict?.recommendedCarryoverMilestones ?? [];

    const now = new Date();
    const defaultTomorrowStart = new Date(now.getTime() + 24 * 60 * 60_000);
    defaultTomorrowStart.setHours(9, 0, 0, 0);
    const defaultTomorrowEnd = new Date(defaultTomorrowStart.getTime() + 8 * 60 * 60_000);

    const scheduledStart = body.scheduledStart
      ? new Date(body.scheduledStart)
      : defaultTomorrowStart;
    const scheduledEnd = body.scheduledEnd
      ? new Date(body.scheduledEnd)
      : defaultTomorrowEnd;

    const newJourneyId = randomUUID();
    const nowIso = now.toISOString();

    const newRow = {
      id: newJourneyId,
      title: (body.title as string | undefined)?.trim() || `${sourceJourney.title} (Continued)`,
      description: sourceJourney.description,
      mode: "scheduled" as const,
      status: "scheduled" as const,
      intensity: sourceJourney.intensity,
      requireVerdictToUnlock: sourceJourney.requireVerdictToUnlock,
      blockProfileId: sourceJourney.blockProfileId,
      scheduledStart: scheduledStart.toISOString(),
      scheduledEnd: scheduledEnd.toISOString(),
      actualStart: null,
      actualEnd: null,
      disciplineScore: null,
      finalVerdictJson: null,
      createdAt: nowIso,
    };

    await deps.db.insert(journeysTable).values(newRow);

    const milestoneRows = [
      ...unfinished.map((m, idx) => ({
        id: randomUUID(),
        journeyId: newJourneyId,
        title: m.title,
        isCompleted: false,
        sortOrder: idx,
        carriedOverFromId: m.id,
        completedAt: null,
      })),
      ...recommendedExtras
        .filter((title) => !unfinished.some((u) => u.title.toLowerCase() === title.toLowerCase()))
        .map((title, idx) => ({
          id: randomUUID(),
          journeyId: newJourneyId,
          title,
          isCompleted: false,
          sortOrder: unfinished.length + idx,
          carriedOverFromId: null,
          completedAt: null,
        })),
    ];

    if (milestoneRows.length > 0) {
      await deps.db.insert(journeyMilestonesTable).values(milestoneRows);
    }

    await deps.broadcastState();
    return c.json(await loadJourneyWithMilestones(deps.db, newRow), 201);
  });

  return router;
}

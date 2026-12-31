import { asc, eq, inArray } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import type { JudifDb } from "../db/client.js";
import {
  courtroomMessagesTable,
  journeysTable,
  leasesTable,
} from "../db/schema.js";
import {
  computeEnforcementState,
  type RuntimeTracker,
} from "./enforcement-service.js";
import { mapCourtroomMessageRow } from "./mappers.js";
import type { WsHub } from "./ws-hub.js";

export class LifecycleScheduler {
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly db: JudifDb,
    private readonly tracker: RuntimeTracker,
    private readonly wsHub: WsHub
  ) {}

  start(intervalMs = 2_000): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tick();
    }, intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /**
   * Executes a lifecycle check:
   * 1. Expires any active leases past `expiresAt`.
   * 2. Transitions active journeys past `scheduledEnd` to `awaiting_verdict`.
   * 3. Auto-starts due `scheduled` journeys when no journey is currently active/awaiting_verdict.
   */
  async tick(now = new Date()): Promise<boolean> {
    if (this.running) return false;
    this.running = true;
    let stateChanged = false;
    const nowIso = now.toISOString();

    try {
      // 1. Expire elapsed active leases
      const activeLeases = await this.db
        .select()
        .from(leasesTable)
        .where(eq(leasesTable.status, "active"));

      for (const lease of activeLeases) {
        if (new Date(lease.expiresAt).getTime() <= now.getTime()) {
          await this.db
            .update(leasesTable)
            .set({ status: "expired" })
            .where(eq(leasesTable.id, lease.id));
          stateChanged = true;
        }
      }

      // 2. Transition active journeys whose scheduledEnd has passed
      const activeJourneys = await this.db
        .select()
        .from(journeysTable)
        .where(eq(journeysTable.status, "active"));

      for (const journey of activeJourneys) {
        if (new Date(journey.scheduledEnd).getTime() <= now.getTime()) {
          await this.db
            .update(journeysTable)
            .set({ status: "awaiting_verdict" })
            .where(eq(journeysTable.id, journey.id));

          // Expire any open leases when the journey window closes
          await this.db
            .update(leasesTable)
            .set({ status: "expired" })
            .where(eq(leasesTable.journeyId, journey.id));

          const sysMsgRow = {
            id: randomUUID(),
            journeyId: journey.id,
            role: "system",
            petitionType: "final_hearing",
            content:
              "Scheduled focus window has concluded. Submit your Final Verdict Hearing evidence to close the docket and unlock distractions.",
            attachmentsJson: "[]",
            activitySnapshotJson: null,
            verdictCardJson: null,
            leaseId: null,
            createdAt: nowIso,
          };
          await this.db.insert(courtroomMessagesTable).values(sysMsgRow);
          this.wsHub.broadcast({
            type: "courtroom_message",
            payload: mapCourtroomMessageRow(sysMsgRow),
          });
          stateChanged = true;
        }
      }

      // 3. Auto-activate due scheduled journeys if no journey is currently active or awaiting_verdict
      const blockingJourneys = await this.db
        .select()
        .from(journeysTable)
        .where(inArray(journeysTable.status, ["active", "awaiting_verdict"]));

      if (blockingJourneys.length === 0) {
        const scheduledList = await this.db
          .select()
          .from(journeysTable)
          .where(eq(journeysTable.status, "scheduled"))
          .orderBy(asc(journeysTable.scheduledStart));

        const dueJourney = scheduledList.find(
          (j) => new Date(j.scheduledStart).getTime() <= now.getTime()
        );

        if (dueJourney) {
          await this.db
            .update(journeysTable)
            .set({
              status: "active",
              actualStart: nowIso,
            })
            .where(eq(journeysTable.id, dueJourney.id));

          const sysMsgRow = {
            id: randomUUID(),
            journeyId: dueJourney.id,
            role: "system",
            petitionType: "check_in",
            content: `Chambers are now in session for "${dueJourney.title}" under ${dueJourney.intensity.toUpperCase()} protocol. Distractions are locked.`,
            attachmentsJson: "[]",
            activitySnapshotJson: null,
            verdictCardJson: null,
            leaseId: null,
            createdAt: nowIso,
          };
          await this.db.insert(courtroomMessagesTable).values(sysMsgRow);
          this.wsHub.broadcast({
            type: "courtroom_message",
            payload: mapCourtroomMessageRow(sysMsgRow),
          });
          stateChanged = true;
        }
      }

      if (stateChanged) {
        const state = await computeEnforcementState(this.db, this.tracker, now);
        this.wsHub.broadcast({
          type: "enforcement_state",
          payload: state,
        });
      }
      return stateChanged;
    } finally {
      this.running = false;
    }
  }
}

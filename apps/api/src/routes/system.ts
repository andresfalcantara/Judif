import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import {
  ActivityTelemetryBatchSchema,
  ExtensionHeartbeatRequestSchema,
} from "@judif/shared";
import { activityLogsTable } from "../db/schema.js";
import {
  computeDisciplineAnalytics,
  computeEnforcementState,
} from "../services/enforcement-service.js";
import type { AppDependencies } from "../types.js";

export function createSystemRouter(deps: AppDependencies): Hono {
  const router = new Hono();

  router.get("/health", (c) => {
    return c.json({
      status: "ok",
      service: "judif-api",
      version: "0.1.0",
      wsClients: deps.wsHub.clientCount,
      timestamp: new Date().toISOString(),
    });
  });

  router.get("/state", async (c) => {
    await deps.scheduler.tick();
    const state = await computeEnforcementState(deps.db, deps.tracker);
    return c.json(state);
  });

  router.post("/extension/heartbeat", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const parsed = ExtensionHeartbeatRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: "Invalid heartbeat payload" }, 400);
    }

    const wasConnected = deps.tracker.isExtensionConnected();
    deps.tracker.recordHeartbeat(parsed.data);

    const state = await computeEnforcementState(deps.db, deps.tracker);
    if (!wasConnected) {
      deps.wsHub.broadcast({
        type: "enforcement_state",
        payload: state,
      });
    }
    return c.json(state);
  });

  router.post("/telemetry/activity", async (c) => {
    const body = await c.req.json();
    const parsed = ActivityTelemetryBatchSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: "Invalid telemetry batch", details: parsed.error.flatten() }, 400);
    }

    const nowIso = new Date().toISOString();
    if (parsed.data.entries.length > 0) {
      await deps.db.insert(activityLogsTable).values(
        parsed.data.entries.map((entry) => ({
          id: randomUUID(),
          journeyId: parsed.data.journeyId,
          appName: entry.appName,
          windowTitle: entry.windowTitle,
          seconds: entry.seconds,
          isIdle: entry.isIdle,
          recordedAt: nowIso,
        }))
      );
    }

    return c.json({ recorded: parsed.data.entries.length });
  });

  router.get("/analytics", async (c) => {
    const analytics = await computeDisciplineAnalytics(deps.db);
    return c.json(analytics);
  });

  return router;
}

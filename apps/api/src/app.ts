import { Hono } from "hono";
import { cors } from "hono/cors";
import { serve } from "@hono/node-server";
import type { Server as HttpServer } from "node:http";
import { WebSocketServer } from "ws";
import { createDatabase, type DatabaseContext } from "./db/client.js";
import { createCourtroomRouter } from "./routes/courtroom.js";
import { createJourneysRouter } from "./routes/journeys.js";
import { createProfilesRouter } from "./routes/profiles.js";
import { createSettingsRouter } from "./routes/settings.js";
import { createSystemRouter } from "./routes/system.js";
import {
  RuntimeTracker,
  computeEnforcementState,
} from "./services/enforcement-service.js";
import {
  VercelAIJudgeEngine,
  type JudgeEngine,
} from "./services/judge-service.js";
import { LifecycleScheduler } from "./services/scheduler.js";
import { WsHub } from "./services/ws-hub.js";
import type { AppDependencies } from "./types.js";

export interface CreateJudifAppOptions {
  dbPath?: string;
  dbContext?: DatabaseContext;
  judgeEngine?: JudgeEngine;
  enableBackgroundScheduler?: boolean;
}

export interface JudifAppInstance {
  app: Hono;
  deps: AppDependencies;
  dbContext: DatabaseContext;
  close: () => Promise<void>;
}

export async function createJudifApp(
  options: CreateJudifAppOptions = {}
): Promise<JudifAppInstance> {
  const dbContext =
    options.dbContext ?? (await createDatabase(options.dbPath));
  const tracker = new RuntimeTracker();
  const wsHub = new WsHub();
  const judgeEngine = options.judgeEngine ?? new VercelAIJudgeEngine();
  const scheduler = new LifecycleScheduler(dbContext.db, tracker, wsHub);

  const broadcastState = async (): Promise<void> => {
    const state = await computeEnforcementState(dbContext.db, tracker);
    wsHub.broadcast({
      type: "enforcement_state",
      payload: state,
    });
  };

  const deps: AppDependencies = {
    db: dbContext.db,
    tracker,
    wsHub,
    judgeEngine,
    scheduler,
    broadcastState,
  };

  const app = new Hono();

  app.use(
    "*",
    cors({
      origin: "*",
      allowMethods: ["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"],
      allowHeaders: ["Content-Type", "Authorization"],
    })
  );

  app.route("/api", createSystemRouter(deps));
  app.route("/api/settings", createSettingsRouter(deps));
  app.route("/api", createProfilesRouter(deps));
  app.route("/api/journeys", createJourneysRouter(deps));
  app.route("/api", createCourtroomRouter(deps));

  if (options.enableBackgroundScheduler !== false) {
    scheduler.start(2_000);
  }

  return {
    app,
    deps,
    dbContext,
    close: async () => {
      scheduler.stop();
      dbContext.client.close();
    },
  };
}

export interface StartedJudifServer extends JudifAppInstance {
  port: number;
  wss: WebSocketServer;
  stopServer: () => Promise<void>;
}

export async function startJudifServer(
  options: CreateJudifAppOptions & { port?: number; hostname?: string } = {}
): Promise<StartedJudifServer> {
  const instance = await createJudifApp(options);
  const port = options.port ?? Number(process.env.JUDIF_API_PORT ?? 4317);
  const hostname = options.hostname ?? "127.0.0.1";

  let actualPort = port;
  const server = await new Promise<HttpServer>((resolveServer) => {
    const s = serve(
      {
        fetch: instance.app.fetch,
        port,
        hostname,
      },
      (info) => {
        actualPort = info.port;
        resolveServer(s as unknown as HttpServer);
      }
    );
  });

  const wss = new WebSocketServer({
    server,
    path: "/ws",
  });

  wss.on("connection", async (ws) => {
    instance.deps.wsHub.addClient(ws);
    const state = await computeEnforcementState(
      instance.deps.db,
      instance.deps.tracker
    );
    ws.send(
      JSON.stringify({
        type: "enforcement_state",
        payload: state,
      })
    );
  });

  return {
    ...instance,
    port: actualPort,
    wss,
    stopServer: async () => {
      await new Promise<void>((res) => wss.close(() => res()));
      await new Promise<void>((res, rej) =>
        server.close((err) => (err ? rej(err) : res()))
      );
      await instance.close();
    },
  };
}

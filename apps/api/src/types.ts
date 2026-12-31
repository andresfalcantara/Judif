import type { JudifDb } from "./db/client.js";
import type { RuntimeTracker } from "./services/enforcement-service.js";
import type { JudgeEngine } from "./services/judge-service.js";
import type { LifecycleScheduler } from "./services/scheduler.js";
import type { WsHub } from "./services/ws-hub.js";

export interface AppDependencies {
  db: JudifDb;
  tracker: RuntimeTracker;
  wsHub: WsHub;
  judgeEngine: JudgeEngine;
  scheduler: LifecycleScheduler;
  broadcastState: () => Promise<void>;
}

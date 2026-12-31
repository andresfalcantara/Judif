import { Hono } from "hono";
import { eq } from "drizzle-orm";
import {
  DEFAULT_MODELS_BY_PROVIDER,
  SettingsUpdateSchema,
  TestAIConnectionRequestSchema,
  type AIProvider,
} from "@judif/shared";
import { appSettingsTable } from "../db/schema.js";
import { mapSettingsRow } from "../services/mappers.js";
import type { AppDependencies } from "../types.js";

export function createSettingsRouter(deps: AppDependencies): Hono {
  const router = new Hono();

  router.get("/", async (c) => {
    const [row] = await deps.db
      .select()
      .from(appSettingsTable)
      .where(eq(appSettingsTable.id, "default"))
      .limit(1);

    if (!row) {
      return c.json({ error: "Settings not initialized" }, 500);
    }
    return c.json(mapSettingsRow(row));
  });

  router.patch("/", async (c) => {
    const body = await c.req.json();
    const parsed = SettingsUpdateSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: "Invalid settings payload", details: parsed.error.flatten() }, 400);
    }

    const [current] = await deps.db
      .select()
      .from(appSettingsTable)
      .where(eq(appSettingsTable.id, "default"))
      .limit(1);

    if (!current) {
      return c.json({ error: "Settings not initialized" }, 500);
    }

    const input = parsed.data;
    const nextProvider = (input.activeProvider ?? current.activeProvider) as AIProvider;
    const providerChanged = nextProvider !== current.activeProvider;
    const providerDefaults = DEFAULT_MODELS_BY_PROVIDER[nextProvider];

    const nextFastModel =
      input.fastModel ?? (providerChanged ? providerDefaults.fastModel : current.fastModel);
    const nextJudgeModel =
      input.judgeModel ?? (providerChanged ? providerDefaults.judgeModel : current.judgeModel);

    const now = new Date().toISOString();
    await deps.db
      .update(appSettingsTable)
      .set({
        activeProvider: nextProvider,
        fastModel: nextFastModel,
        judgeModel: nextJudgeModel,
        defaultIntensity: input.defaultIntensity ?? current.defaultIntensity,
        judgeTone: input.judgeTone ?? current.judgeTone,
        shareActivityWithJudge:
          input.shareActivityWithJudge ?? current.shareActivityWithJudge,
        unprotectedBrowserGuard:
          input.unprotectedBrowserGuard ?? current.unprotectedBrowserGuard,
        launchAtLogin: input.launchAtLogin ?? current.launchAtLogin,
        theme: input.theme ?? current.theme,
        googleApiKey:
          input.apiKeys?.google !== undefined
            ? input.apiKeys.google.trim() || null
            : current.googleApiKey,
        anthropicApiKey:
          input.apiKeys?.anthropic !== undefined
            ? input.apiKeys.anthropic.trim() || null
            : current.anthropicApiKey,
        openaiApiKey:
          input.apiKeys?.openai !== undefined
            ? input.apiKeys.openai.trim() || null
            : current.openaiApiKey,
        updatedAt: now,
      })
      .where(eq(appSettingsTable.id, "default"));

    const [updated] = await deps.db
      .select()
      .from(appSettingsTable)
      .where(eq(appSettingsTable.id, "default"))
      .limit(1);

    await deps.broadcastState();
    return c.json(mapSettingsRow(updated!));
  });

  router.post("/test-ai", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const parsed = TestAIConnectionRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: "Invalid test payload", details: parsed.error.flatten() }, 400);
    }

    const [settings] = await deps.db
      .select()
      .from(appSettingsTable)
      .where(eq(appSettingsTable.id, "default"))
      .limit(1);

    const result = await deps.judgeEngine.testConnection({
      settings: settings!,
      providerOverride: parsed.data.provider,
      apiKeyOverride: parsed.data.apiKey,
      modelOverride: parsed.data.model,
    });

    return c.json(result, result.ok ? 200 : 422);
  });

  return router;
}

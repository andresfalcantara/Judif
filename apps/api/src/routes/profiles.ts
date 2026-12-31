import { Hono } from "hono";
import { asc, eq, inArray } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import {
  BlockProfileCreateSchema,
  BlockRuleCreateSchema,
  BlockRuleUpdateSchema,
  normalizeDomain,
} from "@judif/shared";
import {
  blockProfilesTable,
  blockRulesTable,
  journeysTable,
} from "../db/schema.js";
import { mapBlockProfileRow, mapBlockRuleRow } from "../services/mappers.js";
import type { AppDependencies } from "../types.js";

async function isProfileLockedByActiveJourney(
  deps: AppDependencies,
  profileId: string
): Promise<boolean> {
  const rows = await deps.db
    .select()
    .from(journeysTable)
    .where(inArray(journeysTable.status, ["active", "awaiting_verdict"]));
  return rows.some((j) => j.blockProfileId === profileId);
}

function normalizePattern(kind: string, pattern: string): string {
  const trimmed = pattern.trim();
  if (
    kind === "domain" ||
    (kind === "allowance" &&
      trimmed.includes(".") &&
      !trimmed.toLowerCase().endsWith(".exe"))
  ) {
    return normalizeDomain(trimmed);
  }
  return trimmed;
}

export function createProfilesRouter(deps: AppDependencies): Hono {
  const router = new Hono();

  router.get("/profiles", async (c) => {
    const profiles = await deps.db
      .select()
      .from(blockProfilesTable)
      .orderBy(asc(blockProfilesTable.createdAt));
    const allRules = await deps.db
      .select()
      .from(blockRulesTable)
      .orderBy(asc(blockRulesTable.createdAt));

    const mapped = profiles.map((p) =>
      mapBlockProfileRow(
        p,
        allRules.filter((r) => r.profileId === p.id).map(mapBlockRuleRow)
      )
    );
    return c.json(mapped);
  });

  router.post("/profiles", async (c) => {
    const body = await c.req.json();
    const parsed = BlockProfileCreateSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: "Invalid profile payload", details: parsed.error.flatten() }, 400);
    }

    const now = new Date().toISOString();
    const newId = randomUUID();
    await deps.db.insert(blockProfilesTable).values({
      id: newId,
      name: parsed.data.name.trim(),
      isDefault: false,
      createdAt: now,
    });

    if (parsed.data.copyFromDefault) {
      const [defaultProfile] = await deps.db
        .select()
        .from(blockProfilesTable)
        .where(eq(blockProfilesTable.isDefault, true))
        .limit(1);

      if (defaultProfile) {
        const defaultRules = await deps.db
          .select()
          .from(blockRulesTable)
          .where(eq(blockRulesTable.profileId, defaultProfile.id));

        if (defaultRules.length > 0) {
          await deps.db.insert(blockRulesTable).values(
            defaultRules.map((r) => ({
              id: randomUUID(),
              profileId: newId,
              kind: r.kind,
              pattern: r.pattern,
              category: r.category,
              isEnabled: r.isEnabled,
              note: r.note,
              createdAt: now,
            }))
          );
        }
      }
    }

    const [created] = await deps.db
      .select()
      .from(blockProfilesTable)
      .where(eq(blockProfilesTable.id, newId));
    const rules = await deps.db
      .select()
      .from(blockRulesTable)
      .where(eq(blockRulesTable.profileId, newId));

    return c.json(mapBlockProfileRow(created!, rules.map(mapBlockRuleRow)), 201);
  });

  router.post("/rules", async (c) => {
    const body = await c.req.json();
    const parsed = BlockRuleCreateSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: "Invalid rule payload", details: parsed.error.flatten() }, 400);
    }

    let profileId = parsed.data.profileId;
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

    // Anti-cheat: cannot add standing allowances while a Journey using this profile is active
    if (
      parsed.data.kind === "allowance" &&
      (await isProfileLockedByActiveJourney(deps, profileId))
    ) {
      return c.json(
        {
          error:
            "Cannot add standing allowances while an active Journey is enforcing this profile. Petition Judif in The Courtroom for an exception lease instead.",
        },
        403
      );
    }

    const now = new Date().toISOString();
    const ruleRow = {
      id: randomUUID(),
      profileId,
      kind: parsed.data.kind,
      pattern: normalizePattern(parsed.data.kind, parsed.data.pattern),
      category: parsed.data.category,
      isEnabled: parsed.data.isEnabled,
      note: parsed.data.note ?? null,
      createdAt: now,
    };

    await deps.db.insert(blockRulesTable).values(ruleRow);
    await deps.broadcastState();
    return c.json(mapBlockRuleRow(ruleRow), 201);
  });

  router.patch("/rules/:id", async (c) => {
    const ruleId = c.req.param("id");
    const body = await c.req.json();
    const parsed = BlockRuleUpdateSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: "Invalid rule update", details: parsed.error.flatten() }, 400);
    }

    const [existing] = await deps.db
      .select()
      .from(blockRulesTable)
      .where(eq(blockRulesTable.id, ruleId))
      .limit(1);

    if (!existing) {
      return c.json({ error: "Block rule not found" }, 404);
    }

    const locked = await isProfileLockedByActiveJourney(deps, existing.profileId);
    if (locked) {
      const weakensBlock =
        (existing.kind !== "allowance" &&
          (parsed.data.isEnabled === false ||
            (parsed.data.pattern !== undefined &&
              normalizePattern(existing.kind, parsed.data.pattern) !==
                existing.pattern))) ||
        (existing.kind === "allowance" &&
          (parsed.data.isEnabled === true || parsed.data.pattern !== undefined));

      if (weakensBlock) {
        return c.json(
          {
            error:
              "Block rules cannot be disabled or weakened while a Journey is active.",
          },
          403
        );
      }
    }

    const nextPattern =
      parsed.data.pattern !== undefined
        ? normalizePattern(existing.kind, parsed.data.pattern)
        : existing.pattern;

    await deps.db
      .update(blockRulesTable)
      .set({
        pattern: nextPattern,
        category: parsed.data.category ?? existing.category,
        isEnabled: parsed.data.isEnabled ?? existing.isEnabled,
        note: parsed.data.note !== undefined ? parsed.data.note : existing.note,
      })
      .where(eq(blockRulesTable.id, ruleId));

    const [updated] = await deps.db
      .select()
      .from(blockRulesTable)
      .where(eq(blockRulesTable.id, ruleId))
      .limit(1);

    await deps.broadcastState();
    return c.json(mapBlockRuleRow(updated!));
  });

  router.delete("/rules/:id", async (c) => {
    const ruleId = c.req.param("id");
    const [existing] = await deps.db
      .select()
      .from(blockRulesTable)
      .where(eq(blockRulesTable.id, ruleId))
      .limit(1);

    if (!existing) {
      return c.json({ error: "Block rule not found" }, 404);
    }

    if (
      existing.kind !== "allowance" &&
      (await isProfileLockedByActiveJourney(deps, existing.profileId))
    ) {
      return c.json(
        {
          error: "Cannot delete block rules while a Journey is active.",
        },
        403
      );
    }

    await deps.db.delete(blockRulesTable).where(eq(blockRulesTable.id, ruleId));
    await deps.broadcastState();
    return c.json({ deleted: true, id: ruleId });
  });

  return router;
}

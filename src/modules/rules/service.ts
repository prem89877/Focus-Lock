import type { z } from "zod";

import { toPage, type Page } from "../../lib/api/pagination.ts";
import { AppError } from "../../lib/errors/app-error.ts";
import { unwrap, type DbErrorOverrides } from "../../lib/errors/db-error.ts";
import type { Db } from "../../lib/supabase/types.ts";
import { MANAGERS, requireRole } from "../families/service.ts";
import type {
  createRuleSchema,
  createTargetSchema,
  listRulesSchema,
  scheduleSchema,
  updateRuleSchema,
} from "./schemas.ts";

// Every write goes through the 0013 functions: they authorize, lock, audit and (by trigger)
// queue policy jobs in one transaction. Quotas are enforced by the 0026 insert trigger.

const RULE_COLUMNS = "id, user_id, family_id, name, is_enabled, revision, created_at, updated_at";

type RuleRow = {
  id: string;
  user_id: string | null;
  family_id: string | null;
  name: string;
  is_enabled: boolean;
  revision: number;
  created_at: string;
  updated_at: string;
};

const toRule = (row: RuleRow) => ({
  id: row.id,
  scope: row.family_id ? ("family" as const) : ("personal" as const),
  familyId: row.family_id,
  name: row.name,
  enabled: row.is_enabled,
  revision: row.revision,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const ruleNotFound = () => new AppError("NOT_FOUND", "Rule not found");

/** RLS hides rules the caller may not see, so they are reported as not found. */
async function loadRule(db: Db, ruleId: string): Promise<RuleRow> {
  const row = unwrap(await db.from("blocking_rules").select(RULE_COLUMNS).eq("id", ruleId).maybeSingle());
  if (!row) throw ruleNotFound();
  return row;
}

/** Personal rule: its owner. Family rule: owner/admin. */
async function loadManagedRule(db: Db, userId: string, ruleId: string): Promise<RuleRow> {
  const rule = await loadRule(db, ruleId);
  if (rule.family_id) {
    await requireRole(db, userId, rule.family_id, MANAGERS);
  } else if (rule.user_id !== userId) {
    throw new AppError("AUTHORIZATION_ERROR", "You are not allowed to manage this rule");
  }
  return rule;
}

export async function createRule(db: Db, userId: string, input: z.infer<typeof createRuleSchema>) {
  if (input.familyId) await requireRole(db, userId, input.familyId, MANAGERS);
  const ruleId = unwrap(
    await db.rpc("create_blocking_rule", { p_name: input.name, p_family_id: input.familyId }),
  );
  return { ruleId };
}

export async function listRules(db: Db, userId: string, q: z.infer<typeof listRulesSchema>) {
  let query = db.from("blocking_rules").select(RULE_COLUMNS);
  if (q.scope === "personal") query = query.eq("user_id", userId);
  if (q.scope === "family") query = query.not("family_id", "is", null);
  if (q.familyId) {
    await requireRole(db, userId, q.familyId);
    query = query.eq("family_id", q.familyId);
  }
  if (q.enabled) query = query.eq("is_enabled", q.enabled === "true");
  const rows = unwrap(
    await query
      .order("created_at", { ascending: false })
      .order("id", { ascending: true })
      .range(q.offset, q.offset + q.limit),
  );
  return toPage(rows, q, toRule);
}

export async function getRule(db: Db, ruleId: string) {
  return toRule(await loadRule(db, ruleId));
}

export async function updateRule(db: Db, userId: string, ruleId: string, input: z.infer<typeof updateRuleSchema>) {
  await loadManagedRule(db, userId, ruleId);
  unwrap(
    await db.rpc("update_blocking_rule", { p_rule_id: ruleId, p_name: input.name, p_is_enabled: input.enabled }),
  );
  return getRule(db, ruleId);
}

/** Hard delete, as designed in the schema. The audit event remains. */
export async function deleteRule(db: Db, userId: string, ruleId: string) {
  await loadManagedRule(db, userId, ruleId);
  unwrap(await db.rpc("delete_blocking_rule", { p_rule_id: ruleId }));
}

const TARGET_ERRORS: DbErrorOverrides = {
  "23505": ["CONFLICT", "This target is already on the rule"],
  "23514": ["VALIDATION_ERROR", "The target is not valid for this rule"],
  "22023": ["VALIDATION_ERROR", "Unsupported platform"],
};

export async function listTargets(db: Db, ruleId: string, page: Page) {
  await loadRule(db, ruleId);
  const rows = unwrap(
    await db
      .from("rule_targets")
      .select("id, target_type, category_id, domain, platform_id, app_identifier, ios_selection_ref, ios_selection_device_id")
      .eq("rule_id", ruleId)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(page.offset, page.offset + page.limit),
  );
  const platforms = unwrap(await db.from("platforms").select("id, code")) ?? [];
  const codes = new Map(platforms.map((p) => [p.id, p.code]));
  return toPage(rows, page, (row) => ({
    id: row.id,
    type: row.target_type,
    categoryId: row.category_id,
    domain: row.domain,
    platform: row.platform_id ? (codes.get(row.platform_id) ?? null) : null,
    appIdentifier: row.app_identifier,
    selectionRef: row.ios_selection_ref,
    deviceId: row.ios_selection_device_id,
  }));
}

export async function addTarget(
  db: Db,
  userId: string,
  ruleId: string,
  input: z.infer<typeof createTargetSchema>,
) {
  await loadManagedRule(db, userId, ruleId);
  const targetId = unwrap(
    await db.rpc("add_rule_target", {
      p_rule_id: ruleId,
      p_target_type: input.type,
      ...(input.type === "domain" && { p_domain: input.domain }),
      ...(input.type === "category" && { p_category_id: input.categoryId }),
      ...(input.type === "app" && { p_platform_code: input.platform, p_app_identifier: input.appIdentifier }),
      ...(input.type === "ios_selection" && {
        p_ios_selection_ref: input.selectionRef,
        p_ios_device_id: input.deviceId,
      }),
    }),
    TARGET_ERRORS,
  );
  return { targetId };
}

/** The remove functions take only the child id, so the parent in the URL is checked here. */
async function assertChild(db: Db, table: "rule_targets" | "rule_schedules", ruleId: string, id: string) {
  const row = unwrap(await db.from(table).select("id").eq("id", id).eq("rule_id", ruleId).maybeSingle());
  if (!row) {
    throw new AppError("NOT_FOUND", table === "rule_targets" ? "Target not found" : "Schedule not found");
  }
}

export async function removeTarget(db: Db, userId: string, ruleId: string, targetId: string) {
  await loadManagedRule(db, userId, ruleId);
  await assertChild(db, "rule_targets", ruleId, targetId);
  unwrap(await db.rpc("remove_rule_target", { p_target_id: targetId }));
}

const SCHEDULE_ERRORS: DbErrorOverrides = {
  "23514": ["VALIDATION_ERROR", "Invalid schedule or unknown time zone"],
};

const scheduleArgs = (s: z.infer<typeof scheduleSchema>) => ({
  p_days: s.days,
  p_start: s.startTime,
  p_end: s.endTime,
  p_timezone: s.timezone,
});

export async function listSchedules(db: Db, ruleId: string, page: Page) {
  await loadRule(db, ruleId);
  const rows = unwrap(
    await db
      .from("rule_schedules")
      .select("id, days_of_week, start_time, end_time, timezone, is_overnight")
      .eq("rule_id", ruleId)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(page.offset, page.offset + page.limit),
  );
  return toPage(rows, page, (row) => ({
    id: row.id,
    days: row.days_of_week,
    startTime: String(row.start_time).slice(0, 5),
    endTime: String(row.end_time).slice(0, 5),
    timezone: row.timezone,
    overnight: row.is_overnight,
  }));
}

export async function addSchedule(db: Db, userId: string, ruleId: string, input: z.infer<typeof scheduleSchema>) {
  await loadManagedRule(db, userId, ruleId);
  const scheduleId = unwrap(
    await db.rpc("add_rule_schedule", { p_rule_id: ruleId, ...scheduleArgs(input) }),
    SCHEDULE_ERRORS,
  );
  return { scheduleId };
}

export async function updateSchedule(
  db: Db,
  userId: string,
  ruleId: string,
  scheduleId: string,
  input: z.infer<typeof scheduleSchema>,
) {
  await loadManagedRule(db, userId, ruleId);
  await assertChild(db, "rule_schedules", ruleId, scheduleId);
  unwrap(
    await db.rpc("update_rule_schedule", { p_schedule_id: scheduleId, ...scheduleArgs(input) }),
    SCHEDULE_ERRORS,
  );
}

export async function removeSchedule(db: Db, userId: string, ruleId: string, scheduleId: string) {
  await loadManagedRule(db, userId, ruleId);
  await assertChild(db, "rule_schedules", ruleId, scheduleId);
  unwrap(await db.rpc("delete_rule_schedule", { p_schedule_id: scheduleId }));
}

/** RLS shows managers all assignments and other viewers only their own device. */
export async function listAssignments(db: Db, ruleId: string, page: Page) {
  await loadRule(db, ruleId);
  const rows = unwrap(
    await db
      .from("rule_device_assignments")
      .select("device_id, created_at")
      .eq("rule_id", ruleId)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(page.offset, page.offset + page.limit),
  );
  return toPage(rows, page, (row) => ({ deviceId: row.device_id, assignedAt: row.created_at }));
}

/** Idempotent. The database checks that the device is active and in the rule's scope. */
export async function assignDevice(db: Db, userId: string, ruleId: string, deviceId: string) {
  await loadManagedRule(db, userId, ruleId);
  const assignmentId = unwrap(await db.rpc("assign_rule_to_device", { p_rule_id: ruleId, p_device_id: deviceId }), {
    "23514": ["CONFLICT", "The device is not eligible: it must be active and in the same scope as the rule"],
  });
  return { assignmentId };
}

export async function unassignDevice(db: Db, userId: string, ruleId: string, deviceId: string) {
  await loadManagedRule(db, userId, ruleId);
  unwrap(await db.rpc("unassign_rule_from_device", { p_rule_id: ruleId, p_device_id: deviceId }), {
    "22023": ["NOT_FOUND", "Assignment not found"],
  });
}

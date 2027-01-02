import { z } from "zod";

import { pageShape, toPage } from "../../lib/api/pagination.ts";
import { AppError } from "../../lib/errors/app-error.ts";
import { unwrap } from "../../lib/errors/db-error.ts";
import type { Db } from "../../lib/supabase/types.ts";
import { uuid } from "../../lib/validation/parse.ts";

// The database (0020, 0021) owns eligibility, timing, limits, the state machine, audit and policy
// jobs. This module only calls those functions and reports what has reached the device.

const reasonCode = z.enum(["work", "study", "health", "safety", "mistake", "other"]);

export const createUnlockSchema = z.strictObject({
  ruleId: uuid,
  deviceId: uuid,
  type: z.enum(["standard", "emergency"]).default("standard"),
  reasonCode: reasonCode.default("other"),
  partnershipId: uuid.optional(),
});
export const decisionSchema = z.strictObject({ approve: z.boolean(), reasonCode: reasonCode.optional() });
export const revokeSchema = z.strictObject({ reasonCode: reasonCode.optional() });
export const listUnlocksSchema = z.strictObject({
  ...pageShape,
  status: z
    .enum(["pending", "cooling_down", "approved", "rejected", "expired", "cancelled", "revoked"])
    .optional(),
});
export const unlockPolicySchema = z
  .strictObject({
    mode: z.enum(["flexible", "timed", "cooldown", "accountability"]),
    lockMinutes: z.number().int().min(1).max(43_200).optional(),
    windowMinutes: z.number().int().min(1).max(1440).optional(),
  })
  .refine((p) => (p.mode === "timed") === (p.lockMinutes !== undefined), {
    path: ["lockMinutes"],
    message: "Required for timed mode only",
  });

const COLUMNS =
  "id, rule_id, device_id, family_id, request_type, mode, approval_type, status, reason_code, window_minutes, requested_at, available_at, decision_deadline, approved_at, unlock_expires_at, closed_at";

type Row = {
  id: string;
  rule_id: string;
  device_id: string;
  family_id: string | null;
  request_type: string;
  mode: string;
  approval_type: string;
  status: string;
  reason_code: string;
  window_minutes: number;
  requested_at: string;
  available_at: string | null;
  decision_deadline: string | null;
  approved_at: string | null;
  unlock_expires_at: string | null;
  closed_at: string | null;
};

const past = (time: string | null, now: number) => !!time && Date.parse(time) <= now;

/** Display only: the scheduled job may not have labelled an expired row yet. */
function effectiveStatus(row: Row, now: number): string {
  if (row.status === "approved" && past(row.unlock_expires_at, now)) return "expired";
  if ((row.status === "pending" || row.status === "cooling_down") && past(row.decision_deadline, now)) {
    return "expired";
  }
  return row.status;
}

function toUnlock(row: Row, now = Date.now()) {
  const status = effectiveStatus(row, now);
  return {
    requestId: row.id,
    ruleId: row.rule_id,
    deviceId: row.device_id,
    familyId: row.family_id,
    type: row.request_type,
    mode: row.mode,
    approvalType: row.approval_type,
    status,
    reasonCode: row.reason_code,
    windowMinutes: row.window_minutes,
    requestedAt: row.requested_at,
    availableAt: row.available_at,
    // A hint for the UI; the database decides with its own clock.
    canComplete: status === "cooling_down" && past(row.available_at, now),
    decisionDeadline: row.decision_deadline,
    approvedAt: row.approved_at,
    expiresAt: row.unlock_expires_at,
    closedAt: row.closed_at,
  };
}

async function loadOwn(db: Db, userId: string, requestId: string): Promise<Row> {
  const row = unwrap(
    await db.from("unlock_requests").select(COLUMNS).eq("id", requestId).eq("requester_id", userId).maybeSingle(),
  );
  if (!row) throw new AppError("NOT_FOUND", "Unlock request not found");
  return row;
}

type Policy = { id: string; document: unknown; generated_at: string };

const lifts = (policy: Policy, requestId: string) =>
  !!(policy.document as { unlocks?: { request_id: string }[] } | null)?.unlocks?.some(
    (u) => u.request_id === requestId,
  );

/**
 * How far the change has travelled. "applied" stages come only from device reports, never from
 * approval or delivery.
 */
async function enforcementState(db: Db, row: Row, status: string) {
  if (!row.approved_at) return { stage: "not_activated", lastDeviceReportAt: null };
  const sync = unwrap(
    await db
      .from("device_sync_states")
      .select("status, target_policy_id, applied_policy_id, last_delivered_at, last_report_at")
      .eq("device_id", row.device_id)
      .maybeSingle(),
  );
  const ids = [sync?.target_policy_id, sync?.applied_policy_id].filter((id): id is string => !!id);
  const policies: Policy[] = ids.length
    ? (unwrap(await db.from("enforcement_policies").select("id, document, generated_at").in("id", ids)) ?? [])
    : [];
  const target = policies.find((p) => p.id === sync?.target_policy_id);
  const applied = policies.find((p) => p.id === sync?.applied_policy_id);

  const active = status === "approved";
  const end = Date.parse(row.closed_at ?? row.unlock_expires_at ?? row.approved_at);
  const reflects = (p: Policy | undefined) =>
    !!p && (active ? lifts(p, row.id) : !lifts(p, row.id) && Date.parse(p.generated_at) >= end);
  const prefix = active ? "" : "restoration_";

  let stage = active ? "awaiting_policy" : "awaiting_restoration";
  if (reflects(applied)) stage = `${prefix}applied`;
  else if (target && reflects(target)) {
    const delivered =
      !!sync?.last_delivered_at && Date.parse(sync.last_delivered_at) >= Date.parse(target.generated_at);
    if (sync?.status === "failed") stage = "device_failed";
    else stage = `${prefix}${active ? "policy_" : ""}${delivered ? "delivered" : "generated"}`;
  }
  return { stage, lastDeviceReportAt: sync?.last_report_at ?? null };
}

export async function listUnlocks(db: Db, userId: string, q: z.infer<typeof listUnlocksSchema>) {
  let query = db.from("unlock_requests").select(COLUMNS).eq("requester_id", userId);
  // Filters the stored status.
  if (q.status) query = query.eq("status", q.status);
  const rows = unwrap(
    await query
      .order("requested_at", { ascending: false })
      .order("id", { ascending: true })
      .range(q.offset, q.offset + q.limit),
  );
  return toPage(rows, q, (row) => toUnlock(row));
}

export async function getUnlock(db: Db, userId: string, requestId: string) {
  const row = await loadOwn(db, userId, requestId);
  const unlock = toUnlock(row);
  const history =
    unwrap(
      await db
        .from("unlock_decisions")
        .select("actor_type, decision, reason_code, created_at")
        .eq("request_id", requestId)
        .order("created_at", { ascending: true }),
    ) ?? [];
  return {
    ...unlock,
    enforcement: await enforcementState(db, row, unlock.status),
    history: history.map((h) => ({
      actor: h.actor_type,
      decision: h.decision,
      reasonCode: h.reason_code,
      at: h.created_at,
    })),
  };
}

export async function createUnlock(db: Db, userId: string, input: z.infer<typeof createUnlockSchema>) {
  const requestId = unwrap(
    await db.rpc("create_unlock_request", {
      p_rule_id: input.ruleId,
      p_device_id: input.deviceId,
      p_request_type: input.type,
      p_reason_code: input.reasonCode,
      p_partnership_id: input.partnershipId,
    }),
    {
      "22023": [
        "VALIDATION_ERROR",
        "The rule must be enabled and, in accountability mode, one authorised partner selected",
      ],
      "23505": ["CONFLICT", "A request is already open, or today's emergency unlock is used"],
      "23514": ["CONFLICT", "Today's emergency unlock has already been used"],
      "55000": ["CONFLICT", "This rule is locked"],
    },
  );
  return toUnlock(await loadOwn(db, userId, requestId as string));
}

export async function completeCooldown(db: Db, requestId: string) {
  const status = unwrap(await db.rpc("complete_unlock_cooldown", { p_request_id: requestId }), {
    "55000": ["CONFLICT", "The cooldown has not finished"],
    "22023": ["CONFLICT", "The request is not cooling down"],
  });
  return { status };
}

export async function cancelUnlock(db: Db, requestId: string) {
  unwrap(await db.rpc("cancel_unlock_request", { p_request_id: requestId }), {
    "22023": ["CONFLICT", "Only an open request can be cancelled"],
  });
}

export async function revokeUnlock(db: Db, requestId: string, reason?: string) {
  unwrap(await db.rpc("revoke_unlock", { p_request_id: requestId, p_reason_code: reason }), {
    "22023": ["CONFLICT", "There is nothing to revoke"],
  });
}

/** Only requests the caller may decide or oversee; no email, device or activity details. */
export async function listApprovals(db: Db) {
  const rows = unwrap(await db.rpc("list_unlock_requests_for_approval")) ?? [];
  return rows.map((row) => ({
    requestId: row.request_id,
    requesterName: row.requester_name,
    ruleName: row.rule_name,
    type: row.request_type,
    status: row.status,
    reasonCode: row.reason_code,
    requestedAt: row.requested_at,
    decisionDeadline: row.decision_deadline,
    expiresAt: row.unlock_expires_at,
  }));
}

/** The approver's partnership and family role are checked by the database at this moment. */
export async function decideUnlock(db: Db, requestId: string, input: z.infer<typeof decisionSchema>) {
  const status = unwrap(
    await db.rpc("decide_unlock_request", {
      p_request_id: requestId,
      p_approve: input.approve,
      p_reason_code: input.reasonCode,
    }),
    {
      "22023": ["CONFLICT", "The request is not pending"],
      "23505": ["CONFLICT", "Today's emergency unlock has already been used"],
    },
  );
  return { status };
}

export async function getUnlockPolicy(db: Db, ruleId: string) {
  const row = unwrap(
    await db
      .from("blocking_rules")
      .select("unlock_mode, unlock_window_minutes, locked_until")
      .eq("id", ruleId)
      .maybeSingle(),
  );
  if (!row) throw new AppError("NOT_FOUND", "Rule not found");
  return { mode: row.unlock_mode, windowMinutes: row.unlock_window_minutes, lockedUntil: row.locked_until };
}

export async function setUnlockPolicy(db: Db, ruleId: string, input: z.infer<typeof unlockPolicySchema>) {
  unwrap(
    await db.rpc("set_rule_unlock_policy", {
      p_rule_id: ruleId,
      p_mode: input.mode,
      p_lock_minutes: input.lockMinutes,
      p_window_minutes: input.windowMinutes,
    }),
    { "55000": ["CONFLICT", "This rule is locked"] },
  );
  return getUnlockPolicy(db, ruleId);
}

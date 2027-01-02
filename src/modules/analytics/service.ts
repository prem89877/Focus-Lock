import { z } from "zod";

import { pageShape, toPage } from "../../lib/api/pagination.ts";
import { AppError } from "../../lib/errors/app-error.ts";
import { unwrap, type DbError } from "../../lib/errors/db-error.ts";
import type { Db } from "../../lib/supabase/types.ts";
import {
  dateRangeShape,
  eachDay,
  endOfDay,
  isOrdered,
  isWithinLimit,
  LIMIT_ERROR,
  ORDER_ERROR,
  resolveRange,
  startOfDay,
} from "../../lib/validation/date-range.ts";
import { uuid } from "../../lib/validation/parse.ts";
import { MANAGERS, requireRole } from "../families/service.ts";

// Everything here is read from what the database already records. daily_usage_stats is rolled up by a
// trigger (once per stored event), so nothing is counted or written by the application.

const filterShape = {
  ...dateRangeShape,
  deviceId: uuid.optional(),
  scope: z.enum(["personal", "family"]).optional(),
  familyId: uuid.optional(),
};
const personalWithoutFamily = (q: { scope?: string | undefined; familyId?: string | undefined }) =>
  !(q.scope === "personal" && q.familyId);
const FAMILY_ERROR = { path: ["familyId"], message: "Not allowed with personal scope" };

export const statsQuerySchema = z
  .strictObject(filterShape)
  .refine(isOrdered, ORDER_ERROR)
  .refine(isWithinLimit, LIMIT_ERROR)
  .refine(personalWithoutFamily, FAMILY_ERROR);

export const rangeQuerySchema = z
  .strictObject(dateRangeShape)
  .refine(isOrdered, ORDER_ERROR)
  .refine(isWithinLimit, LIMIT_ERROR);

export const syncQuerySchema = z
  .strictObject({ ...pageShape, ...dateRangeShape, deviceId: uuid.optional() })
  .refine(isOrdered, ORDER_ERROR)
  .refine(isWithinLimit, LIMIT_ERROR);

type StatsQuery = z.infer<typeof statsQuerySchema>;

type StatRow = {
  device_id: string;
  stat_date: string;
  blocked_attempts: number;
  enforcement_events: number;
  unlocks: number;
  emergency_unlocks: number;
};

const CHUNK = 1000;
const MAX_ROWS = 20_000;

/** Reads all matching rows in chunks, so the API's row cap can never silently truncate a total. */
async function loadStats(db: Db, userId: string, q: StatsQuery, from: string, to: string) {
  const rows: StatRow[] = [];
  for (;;) {
    let query = db
      .from("daily_usage_stats")
      .select("device_id, stat_date, blocked_attempts, enforcement_events, unlocks, emergency_unlocks")
      .eq("user_id", userId)
      .gte("stat_date", from)
      .lte("stat_date", to);
    if (q.deviceId) query = query.eq("device_id", q.deviceId);
    if (q.familyId) query = query.eq("family_id", q.familyId);
    if (q.scope === "personal") query = query.is("family_id", null);
    if (q.scope === "family") query = query.not("family_id", "is", null);
    const chunk = unwrap(
      await query
        .order("stat_date", { ascending: true })
        .order("id", { ascending: true })
        .range(rows.length, rows.length + CHUNK - 1),
    );
    if (!chunk?.length) return rows;
    rows.push(...chunk);
    if (rows.length > MAX_ROWS) {
      throw new AppError("VALIDATION_ERROR", "Too much data: filter by device or use a shorter range");
    }
  }
}

const emptyTotals = () => ({ blockedAttempts: 0, enforcementEvents: 0, approvedUnlocks: 0, emergencyUnlocks: 0 });

function add(totals: ReturnType<typeof emptyTotals>, row: Omit<StatRow, "device_id" | "stat_date">) {
  totals.blockedAttempts += Number(row.blocked_attempts);
  totals.enforcementEvents += Number(row.enforcement_events);
  totals.approvedUnlocks += Number(row.unlocks);
  totals.emergencyUnlocks += Number(row.emergency_unlocks);
}

/** The caller's own numbers, per UTC day. Days without data are returned as zeros. */
export async function getSummary(db: Db, userId: string, q: StatsQuery) {
  const { from, to } = resolveRange(q);
  const days = new Map(eachDay(from, to).map((date) => [date, emptyTotals()]));
  const totals = emptyTotals();
  for (const row of await loadStats(db, userId, q, from, to)) {
    const day = days.get(row.stat_date);
    if (!day) continue;
    add(day, row);
    add(totals, row);
  }
  return {
    from,
    to,
    timezone: "UTC",
    totals,
    days: [...days].map(([date, values]) => ({ date, ...values })),
  };
}

/** The caller's own numbers per device. Devices without data in the range are not listed. */
export async function getDeviceSummary(db: Db, userId: string, q: StatsQuery) {
  const { from, to } = resolveRange(q);
  const perDevice = new Map<string, ReturnType<typeof emptyTotals>>();
  for (const row of await loadStats(db, userId, q, from, to)) {
    const totals = perDevice.get(row.device_id) ?? emptyTotals();
    add(totals, row);
    perDevice.set(row.device_id, totals);
  }
  const ids = [...perDevice.keys()];
  // One query for all names. A device that RLS no longer shows keeps its numbers without a name.
  const devices = ids.length ? (unwrap(await db.from("devices").select("id, name").in("id", ids)) ?? []) : [];
  const names = new Map(devices.map((d) => [d.id, d.name]));
  return {
    from,
    to,
    timezone: "UTC",
    devices: ids.sort().map((id) => ({ deviceId: id, name: names.get(id) ?? null, ...perDevice.get(id)! })),
  };
}

const toCount = (result: { count: number | null; error: DbError | null }) => {
  unwrap({ data: null, error: result.error });
  return result.count ?? 0;
};

/**
 * The caller's unlock requests, grouped by the day they were REQUESTED. (The daily summary counts
 * approvals on the day they were approved.)
 */
export async function getUnlockStats(db: Db, userId: string, q: StatsQuery) {
  const { from, to } = resolveRange(q);
  const requests = () => {
    let query = db
      .from("unlock_requests")
      .select("id", { count: "exact", head: true })
      .eq("requester_id", userId)
      .gte("requested_at", startOfDay(from))
      .lt("requested_at", endOfDay(to));
    if (q.deviceId) query = query.eq("device_id", q.deviceId);
    if (q.familyId) query = query.eq("family_id", q.familyId);
    if (q.scope === "personal") query = query.is("family_id", null);
    if (q.scope === "family") query = query.not("family_id", "is", null);
    return query;
  };
  const [requested, approved, rejected, cancelled, emergencyRequested, emergencyApproved, cooldownApproved] = (
    await Promise.all([
      requests(),
      requests().not("approved_at", "is", null),
      requests().eq("status", "rejected"),
      requests().eq("status", "cancelled"),
      requests().eq("request_type", "emergency"),
      requests().eq("request_type", "emergency").not("approved_at", "is", null),
      requests().eq("mode", "cooldown").eq("request_type", "standard").not("approved_at", "is", null),
    ])
  ).map(toCount);
  return {
    from,
    to,
    timezone: "UTC",
    requested,
    approved,
    rejected,
    cancelled,
    emergencyRequested,
    emergencyApproved,
    cooldownApproved,
  };
}

/**
 * Policy and synchronisation state of the caller's own devices. Delivered, acknowledged and applied
 * are different things: only a device report makes a policy "applied".
 */
export async function getSyncStats(db: Db, userId: string, q: z.infer<typeof syncQuerySchema>) {
  const { from, to } = resolveRange(q);
  let deviceQuery = db.from("devices").select("id, name, status, last_seen_at").eq("user_id", userId);
  if (q.deviceId) deviceQuery = deviceQuery.eq("id", q.deviceId);
  const page = toPage(
    unwrap(await deviceQuery.order("id", { ascending: true }).range(q.offset, q.offset + q.limit)),
    q,
    (device) => device,
  );

  const ids = page.items.map((d) => d.id);
  const states = ids.length
    ? (unwrap(
        await db
          .from("device_sync_states")
          .select(
            "device_id, status, target_version, applied_version, error_code, last_delivered_at, last_success_at, last_failure_at",
          )
          .in("device_id", ids),
      ) ?? [])
    : [];
  const byDevice = new Map(states.map((s) => [s.device_id, s]));

  const events = (code: string) => {
    let query = db
      .from("activity_logs")
      .select("id", { count: "exact", head: true })
      .eq("user_id", userId)
      .eq("event_code", code)
      .gte("occurred_at", startOfDay(from))
      .lt("occurred_at", endOfDay(to));
    if (q.deviceId) query = query.eq("device_id", q.deviceId);
    return query;
  };
  const [published, applied, failed, generationFailed] = (
    await Promise.all([
      events("policy.published"),
      events("sync.applied"),
      events("sync.failed"),
      events("policy.job_failed"),
    ])
  ).map(toCount);

  return {
    from,
    to,
    timezone: "UTC",
    events: {
      policiesPublished: published,
      appliedReports: applied,
      failedReports: failed,
      policyGenerationFailures: generationFailed,
    },
    devices: {
      ...page,
      items: page.items.map((d) => {
        const s = byDevice.get(d.id);
        return {
          deviceId: d.id,
          name: d.name,
          status: d.status,
          lastSeenAt: d.last_seen_at,
          syncStatus: s?.status ?? "pending",
          targetVersion: s?.target_version ?? 0,
          appliedVersion: s?.applied_version ?? 0,
          errorCode: s?.error_code ?? null,
          lastDeliveredAt: s?.last_delivered_at ?? null,
          lastAppliedAt: s?.last_success_at ?? null,
          lastFailureAt: s?.last_failure_at ?? null,
        };
      }),
    },
  };
}

/** Owner/admin only: one total per active member for family-scoped activity. No detail rows. */
export async function getFamilySummary(
  db: Db,
  userId: string,
  familyId: string,
  q: z.infer<typeof rangeQuerySchema>,
) {
  await requireRole(db, userId, familyId, MANAGERS);
  const { from, to } = resolveRange(q);
  const rows =
    unwrap(await db.rpc("get_family_usage_summary", { p_family_id: familyId, p_from: from, p_to: to })) ?? [];
  const totals = emptyTotals();
  const members = rows.map((row) => {
    add(totals, row);
    const own = emptyTotals();
    add(own, row);
    return { userId: row.user_id, displayName: row.display_name, ...own };
  });
  return { familyId, from, to, timezone: "UTC", totals, members };
}

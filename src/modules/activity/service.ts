import { z } from "zod";

import { pageShape, toPage } from "../../lib/api/pagination.ts";
import { AppError } from "../../lib/errors/app-error.ts";
import { unwrap, type DbErrorOverrides } from "../../lib/errors/db-error.ts";
import type { Db } from "../../lib/supabase/types.ts";
import { dateRangeShape, endOfDay, isOrdered, ORDER_ERROR, startOfDay } from "../../lib/validation/date-range.ts";
import { uuid } from "../../lib/validation/parse.ts";
import { domain } from "../rules/schemas.ts";

// activity_logs is written only by the database (migrations 0022, 0023). Users read their own rows;
// family managers get totals only (see the analytics module) and partners get nothing.

/** The values of activity_logs_type_chk. */
export const CATEGORIES = [
  "block_attempt",
  "enforcement",
  "rule_change",
  "unlock",
  "device_registration",
  "device_sync",
  "security",
] as const;

export const listActivitySchema = z
  .strictObject({
    ...pageShape,
    ...dateRangeShape,
    category: z.enum(CATEGORIES).optional(),
    deviceId: uuid.optional(),
    scope: z.enum(["personal", "family"]).optional(),
    familyId: uuid.optional(),
    sort: z.enum(["asc", "desc"]).default("desc"),
  })
  .refine(isOrdered, ORDER_ERROR)
  .refine((q) => !(q.scope === "personal" && q.familyId), {
    path: ["familyId"],
    message: "Not allowed with personal scope",
  });

// Only the keys ingest_device_activity accepts. No URLs, titles, timestamps or free text.
export const ingestSchema = z.strictObject({
  events: z
    .array(
      z.strictObject({
        clientEventId: uuid,
        type: z.enum(["block_attempt", "enforcement"]),
        code: z.string().regex(/^[a-z0-9_]{1,40}$/, "Lower-case letters, digits and underscores"),
        ruleId: uuid,
        domain: domain.optional(),
      }),
    )
    .min(1)
    .max(100),
});
/** 100 events with the longest domains do not fit the default body limit. */
export const INGEST_MAX_BYTES = 64 * 1024;

const COLUMNS = "id, event_type, event_code, device_id, rule_id, family_id, domain, occurred_at";

type Row = {
  id: string;
  event_type: string;
  event_code: string;
  device_id: string | null;
  rule_id: string | null;
  family_id: string | null;
  domain: string | null;
  occurred_at: string;
};

const toActivity = (row: Row) => ({
  id: row.id,
  category: row.event_type,
  event: row.event_code,
  deviceId: row.device_id,
  ruleId: row.rule_id,
  familyId: row.family_id,
  domain: row.domain,
  occurredAt: row.occurred_at,
});

/** The user ID always comes from the session; RLS enforces the same restriction again. */
export async function listActivity(db: Db, userId: string, q: z.infer<typeof listActivitySchema>) {
  let query = db.from("activity_logs").select(COLUMNS).eq("user_id", userId);
  if (q.category) query = query.eq("event_type", q.category);
  if (q.deviceId) query = query.eq("device_id", q.deviceId);
  if (q.familyId) query = query.eq("family_id", q.familyId);
  if (q.scope === "personal") query = query.is("family_id", null);
  if (q.scope === "family") query = query.not("family_id", "is", null);
  if (q.from) query = query.gte("occurred_at", startOfDay(q.from));
  if (q.to) query = query.lt("occurred_at", endOfDay(q.to));
  const ascending = q.sort === "asc";
  const rows = unwrap(
    await query
      .order("occurred_at", { ascending })
      .order("id", { ascending })
      .range(q.offset, q.offset + q.limit),
  );
  return toPage(rows, q, toActivity);
}

export async function getActivity(db: Db, userId: string, activityId: string) {
  const row = unwrap(
    await db.from("activity_logs").select(COLUMNS).eq("id", activityId).eq("user_id", userId).maybeSingle(),
  );
  if (!row) throw new AppError("NOT_FOUND", "Activity not found");
  return toActivity(row);
}

const INGEST_ERRORS: DbErrorOverrides = { "42501": ["AUTHENTICATION_ERROR", "Device authentication failed"] };

/**
 * Stores device-reported events. Replayed clientEventIds and rules not assigned to this device are
 * skipped by the database, so a retry never counts twice. The server receipt time is recorded.
 */
export async function ingestActivity(db: Db, hash: string, input: z.infer<typeof ingestSchema>) {
  const stored = unwrap(
    await db.rpc("ingest_device_activity", {
      p_secret_hash: hash,
      p_events: input.events.map((e) => ({
        client_event_id: e.clientEventId,
        event_type: e.type,
        event_code: e.code,
        rule_id: e.ruleId,
        ...(e.domain !== undefined && { domain: e.domain }),
      })),
    }),
    INGEST_ERRORS,
  );
  return { received: input.events.length, stored: stored ?? 0 };
}

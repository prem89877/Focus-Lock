import { z } from "zod";

import { AppError } from "../../lib/errors/app-error.ts";
import { unwrap, type DbErrorOverrides } from "../../lib/errors/db-error.ts";
import { clientIp, rateLimit } from "../../lib/security/rate-limit.ts";
import { hashToken, TOKEN_PATTERN } from "../../lib/security/tokens.ts";
import type { Db } from "../../lib/supabase/types.ts";

const AUTH_FAILED = "Device authentication failed";
const AUTH_ERRORS: DbErrorOverrides = { "42501": ["AUTHENTICATION_ERROR", AUTH_FAILED] };

/**
 * Identity comes only from the device credential (Phase 2), never from IDs in the request.
 * Returns the credential hash that the 0017 functions verify. Also applies rate limits.
 */
export function authenticateRequest(request: Request, action: string, limit: number): string {
  rateLimit(`sync-ip:${clientIp(request)}`, 600, 60_000);
  const [scheme, token, extra] = (request.headers.get("authorization") ?? "").split(" ");
  if (scheme !== "Bearer" || !token || extra !== undefined || !TOKEN_PATTERN.test(token)) {
    throw new AppError("AUTHENTICATION_ERROR", AUTH_FAILED);
  }
  const hash = hashToken(token);
  rateLimit(`sync-${action}:${hash}`, limit, 60_000);
  return hash;
}

const checksum = z.string().regex(/^[0-9a-f]{64}$/, "64 lower-case hex characters");

export const policyQuerySchema = z.strictObject({
  knownVersion: z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  knownChecksum: checksum.optional(),
});

export const acknowledgeSchema = z
  .strictObject({
    sequence: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    version: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    checksum,
    outcome: z.enum(["applied", "failed"]),
    errorCode: z.string().regex(/^[A-Za-z0-9_.:-]{1,64}$/).optional(),
  })
  .refine((r) => (r.outcome === "failed") === (r.errorCode !== undefined), {
    path: ["errorCode"],
    message: "Required for failed reports only",
  });

/** Delivery never means applied. Without a policy for the current scope the client keeps its last one. */
export async function fetchPolicy(db: Db, hash: string, q: z.infer<typeof policyQuerySchema>) {
  const rows = unwrap(await db.rpc("fetch_device_policy", { p_secret_hash: hash }), AUTH_ERRORS);
  const row = rows?.[0];
  if (!row) return { status: "not_ready" as const, policy: null };

  const meta = {
    version: row.version,
    schemaVersion: row.schema_version,
    checksum: row.checksum_hex,
    generatedAt: row.generated_at,
  };
  const current =
    q.knownVersion === row.version && (!q.knownChecksum || q.knownChecksum === row.checksum_hex);
  if (current) return { status: "up_to_date" as const, policy: meta };
  // The exact text is returned so that the client can verify the checksum.
  return { status: "update" as const, policy: { ...meta, documentText: row.document_text } };
}

export async function acknowledgePolicy(db: Db, hash: string, report: z.infer<typeof acknowledgeSchema>) {
  const status = unwrap(
    await db.rpc("report_device_sync", {
      p_secret_hash: hash,
      p_sequence: report.sequence,
      p_version: report.version,
      p_checksum_hex: report.checksum,
      p_outcome: report.outcome,
      p_error_code: report.errorCode,
    }),
    { ...AUTH_ERRORS, "22023": ["CONFLICT", "Report rejected: stale, out of order or unknown policy"] },
  );
  return { status };
}

/**
 * Heartbeat plus the server's view. Verifying the credential records last_seen_at with server
 * time; the client cannot set any timestamp or state here.
 */
export async function syncStatus(db: Db, hash: string) {
  const deviceId = unwrap(await db.rpc("verify_device_credential", { p_secret_hash: hash }), AUTH_ERRORS);
  if (!deviceId) throw new AppError("AUTHENTICATION_ERROR", AUTH_FAILED);
  const row = unwrap(
    await db
      .from("device_sync_states")
      .select(
        "status, target_version, applied_version, report_sequence, error_code, last_delivered_at, last_report_at, last_success_at, last_failure_at",
      )
      .eq("device_id", deviceId)
      .maybeSingle(),
  );
  return {
    status: row?.status ?? "pending",
    targetVersion: row?.target_version ?? 0,
    appliedVersion: row?.applied_version ?? 0,
    lastReportSequence: row?.report_sequence ?? 0,
    errorCode: row?.error_code ?? null,
    lastDeliveredAt: row?.last_delivered_at ?? null,
    lastReportAt: row?.last_report_at ?? null,
    lastSuccessAt: row?.last_success_at ?? null,
    lastFailureAt: row?.last_failure_at ?? null,
  };
}

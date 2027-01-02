import { createHash, timingSafeEqual } from "node:crypto";

import { AppError } from "../../lib/errors/app-error.ts";
import { unwrap, type DbError } from "../../lib/errors/db-error.ts";
import type { Db } from "../../lib/supabase/types.ts";
import type { Json } from "../../types/database.types.ts";
import { COMPILER_VERSION, compilePolicy } from "./compiler.ts";

const digest = (value: string) => createHash("sha256").update(value).digest();

/** "Authorization: Bearer <CRON_SECRET>", the header Vercel Cron sends. */
export function assertWorkerRequest(request: Request, secret: string): void {
  const given = request.headers.get("authorization") ?? "";
  if (!timingSafeEqual(digest(given), digest(`Bearer ${secret}`))) {
    throw new AppError("AUTHENTICATION_ERROR", "Authentication required");
  }
}

type Outcome = "succeeded" | "superseded" | "retry" | "failed" | "lost";
type Job = { job_id: string; claim_token: string };

const LEASE_SECONDS = 120;
const LOST = "42501"; // Lease expired, job cancelled or claimed by someone else.

/** Records a short code only: messages may contain rule data. */
async function failJob(db: Db, job: Job, code: string): Promise<Outcome> {
  console.error("Policy job failed:", code);
  const { data, error } = await db.rpc("fail_policy_job", {
    p_job_id: job.job_id,
    p_claim_token: job.claim_token,
    p_error_code: code,
  });
  if (error) return "lost";
  if (data === "superseded") return "superseded";
  return data === "failed" ? "failed" : "retry";
}

const dbCode = (error: DbError) => `db_${(error.code ?? "").replace(/[^A-Za-z0-9]/g, "") || "unknown"}`;

async function processJob(db: Db, job: Job): Promise<Outcome> {
  const claim = { p_job_id: job.job_id, p_claim_token: job.claim_token };
  const input = await db.rpc("get_policy_build_input", claim);
  if (input.error) return input.error.code === LOST ? "lost" : failJob(db, job, dbCode(input.error));
  if (!input.data) return failJob(db, job, "device_inactive");

  let document: Json;
  try {
    document = compilePolicy(input.data) as unknown as Json;
  } catch {
    return failJob(db, job, "invalid_build_input");
  }

  const done = await db.rpc("complete_policy_job", {
    ...claim,
    p_document: document,
    p_compiler_version: COMPILER_VERSION,
  });
  if (done.error) return done.error.code === LOST ? "lost" : failJob(db, job, dbCode(done.error));
  // Null: the device changed scope while compiling and a newer job is queued.
  return done.data ? "succeeded" : "superseded";
}

type Options = { workerId: string; reconcile?: boolean; budgetMs?: number; maxJobs?: number; now?: () => number };

/**
 * One bounded run. Safe to call repeatedly and concurrently: claiming uses SKIP LOCKED, leases
 * recover interrupted jobs, and completing twice returns the same policy.
 */
export async function runPolicyWorker(db: Db, options: Options) {
  const { workerId, reconcile = false, budgetMs = 20_000, maxJobs = 50, now = Date.now } = options;
  const start = now();
  const results: Record<Outcome, number> = { succeeded: 0, superseded: 0, retry: 0, failed: 0, lost: 0 };

  // Queues builds only for active devices that have never had a policy.
  const reconciled = reconcile ? unwrap(await db.rpc("reconcile_policy_jobs", { p_only_missing: true })) : 0;

  let claimed = 0;
  while (claimed < maxJobs && now() - start < budgetMs) {
    const jobs =
      unwrap(
        await db.rpc("claim_policy_jobs", {
          p_worker: workerId,
          p_limit: Math.min(5, maxJobs - claimed),
          p_lease_seconds: LEASE_SECONDS,
        }),
      ) ?? [];
    if (jobs.length === 0) break;
    claimed += jobs.length;
    for (const job of jobs) {
      try {
        results[await processJob(db, job)] += 1;
      } catch {
        // One broken job must not block the rest; its lease expires if this also fails.
        results[await failJob(db, job, "worker_error").catch((): Outcome => "lost")] += 1;
      }
    }
  }

  const stale = await db.rpc("mark_stale_device_syncs", {});
  const health = await db.rpc("get_policy_job_health");
  return {
    claimed,
    ...results,
    reconciled,
    markedStale: stale.error ? null : stale.data,
    queue: health.error ? null : (health.data ?? []).map((row) => ({ status: row.status, count: row.job_count })),
  };
}

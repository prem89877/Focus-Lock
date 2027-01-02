import { deviceRoute } from "../../../../lib/api/handler.ts";
import { ok } from "../../../../lib/api/response.ts";
import { getCronSecret } from "../../../../config/env.ts";
import { unwrap } from "../../../../lib/errors/db-error.ts";
import { clientIp, rateLimit } from "../../../../lib/security/rate-limit.ts";
import { createAdminClient } from "../../../../lib/supabase/admin.ts";
import { assertWorkerRequest } from "../../../../modules/policies/worker.ts";

const PURGE_BATCH = 10_000;

// Ends due unlocks (which queues policy jobs for the policy worker), labels expired subscriptions
// and deletes one bounded batch of activity data past the 90-day window (migration 0027).
const run = deviceRoute(async (request) => {
  rateLimit(`maintenance:${clientIp(request)}`, 30, 60_000);
  assertWorkerRequest(request, getCronSecret());
  const db = createAdminClient();
  const unlocksExpired = unwrap(await db.rpc("advance_unlock_requests", { p_limit: 1000 }));
  const subscriptionsExpired = unwrap(await db.rpc("expire_subscriptions"));
  // Last, so that a purge failure never delays unlock expiry. A failure is logged by unwrap.
  const purged = unwrap(await db.rpc("purge_expired_activity", { p_batch: PURGE_BATCH }));
  // Counts only: no user data.
  console.info("Maintenance finished:", JSON.stringify({ unlocksExpired, subscriptionsExpired, purged }));
  return ok({ unlocksExpired, subscriptionsExpired, purged }, "Maintenance finished");
});

export const GET = run;
export const POST = run;

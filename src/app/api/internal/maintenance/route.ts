import { deviceRoute } from "../../../../lib/api/handler.ts";
import { ok } from "../../../../lib/api/response.ts";
import { getCronSecret } from "../../../../config/env.ts";
import { unwrap } from "../../../../lib/errors/db-error.ts";
import { clientIp, rateLimit } from "../../../../lib/security/rate-limit.ts";
import { createAdminClient } from "../../../../lib/supabase/admin.ts";
import { assertWorkerRequest } from "../../../../modules/policies/worker.ts";

// Ends due unlocks (which queues policy jobs for the policy worker) and labels expired subscriptions.
const run = deviceRoute(async (request) => {
  rateLimit(`maintenance:${clientIp(request)}`, 30, 60_000);
  assertWorkerRequest(request, getCronSecret());
  const db = createAdminClient();
  const unlocksExpired = unwrap(await db.rpc("advance_unlock_requests", { p_limit: 1000 }));
  const subscriptionsExpired = unwrap(await db.rpc("expire_subscriptions"));
  return ok({ unlocksExpired, subscriptionsExpired }, "Maintenance finished");
});

export const GET = run;
export const POST = run;

import { getCronSecret } from "../../../../config/env.ts";
import { deviceRoute } from "../../../../lib/api/handler.ts";
import { ok } from "../../../../lib/api/response.ts";
import { clientIp, rateLimit } from "../../../../lib/security/rate-limit.ts";
import { createAdminClient } from "../../../../lib/supabase/admin.ts";
import { assertWorkerRequest, runPolicyWorker } from "../../../../modules/policies/worker.ts";

export const maxDuration = 60;

const run = deviceRoute(async (request) => {
  rateLimit(`policy-worker:${clientIp(request)}`, 30, 60_000);
  assertWorkerRequest(request, getCronSecret());
  const reconcile = new URL(request.url).searchParams.get("reconcile") === "true";
  const summary = await runPolicyWorker(createAdminClient(), { workerId: `api-${crypto.randomUUID()}`, reconcile });
  return ok(summary, "Worker run finished");
});

// Vercel Cron calls with GET; other schedulers may use POST.
export const GET = run;
export const POST = run;

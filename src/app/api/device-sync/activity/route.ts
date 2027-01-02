import { deviceRoute } from "../../../../lib/api/handler.ts";
import { ok } from "../../../../lib/api/response.ts";
import { createAdminClient } from "../../../../lib/supabase/admin.ts";
import { parseBody } from "../../../../lib/validation/parse.ts";
import { INGEST_MAX_BYTES, ingestActivity, ingestSchema } from "../../../../modules/activity/service.ts";
import { authenticateRequest } from "../../../../modules/device-sync/service.ts";

export const POST = deviceRoute(async (request) => {
  const hash = authenticateRequest(request, "activity", 30);
  const input = await parseBody(request, ingestSchema, INGEST_MAX_BYTES);
  return ok(await ingestActivity(createAdminClient(), hash, input), "Activity recorded");
});

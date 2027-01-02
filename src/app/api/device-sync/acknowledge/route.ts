import { deviceRoute } from "../../../../lib/api/handler.ts";
import { ok } from "../../../../lib/api/response.ts";
import { createAdminClient } from "../../../../lib/supabase/admin.ts";
import { parseBody } from "../../../../lib/validation/parse.ts";
import { acknowledgePolicy, acknowledgeSchema, authenticateRequest } from "../../../../modules/device-sync/service.ts";

export const POST = deviceRoute(async (request) => {
  const hash = authenticateRequest(request, "ack", 30);
  const report = await parseBody(request, acknowledgeSchema);
  return ok(await acknowledgePolicy(createAdminClient(), hash, report), "Report recorded");
});

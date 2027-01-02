import { deviceRoute } from "../../../../lib/api/handler.ts";
import { ok } from "../../../../lib/api/response.ts";
import { createAdminClient } from "../../../../lib/supabase/admin.ts";
import { parseQuery } from "../../../../lib/validation/parse.ts";
import { authenticateRequest, fetchPolicy, policyQuerySchema } from "../../../../modules/device-sync/service.ts";

export const GET = deviceRoute(async (request) => {
  const hash = authenticateRequest(request, "policy", 60);
  return ok(await fetchPolicy(createAdminClient(), hash, parseQuery(request, policyQuerySchema)));
});

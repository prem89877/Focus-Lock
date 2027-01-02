import { deviceRoute } from "../../../../lib/api/handler.ts";
import { ok } from "../../../../lib/api/response.ts";
import { createAdminClient } from "../../../../lib/supabase/admin.ts";
import { authenticateRequest, syncStatus } from "../../../../modules/device-sync/service.ts";

export const POST = deviceRoute(async (request) => {
  const hash = authenticateRequest(request, "status", 30);
  return ok(await syncStatus(createAdminClient(), hash));
});

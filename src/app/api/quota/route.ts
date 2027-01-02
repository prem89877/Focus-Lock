import { route } from "../../../lib/api/handler.ts";
import { ok } from "../../../lib/api/response.ts";
import { requireUser } from "../../../lib/security/session.ts";
import { parseQuery } from "../../../lib/validation/parse.ts";
import { getQuota, quotaQuerySchema } from "../../../modules/quota/service.ts";

export const GET = route(async (request) => {
  const { supabase, user } = await requireUser();
  const { familyId } = parseQuery(request, quotaQuerySchema);
  return ok(await getQuota(supabase, user.id, familyId));
});

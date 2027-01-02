import { route } from "../../../../lib/api/handler.ts";
import { ok } from "../../../../lib/api/response.ts";
import { rateLimit } from "../../../../lib/security/rate-limit.ts";
import { requireUser } from "../../../../lib/security/session.ts";
import { parseQuery } from "../../../../lib/validation/parse.ts";
import { getDeviceSummary, statsQuerySchema } from "../../../../modules/analytics/service.ts";

export const GET = route(async (request) => {
  const { supabase, user } = await requireUser();
  rateLimit(`analytics:${user.id}`, 60, 60_000);
  return ok(await getDeviceSummary(supabase, user.id, parseQuery(request, statsQuerySchema)));
});

import { route } from "../../../lib/api/handler.ts";
import { ok } from "../../../lib/api/response.ts";
import { rateLimit } from "../../../lib/security/rate-limit.ts";
import { requireUser } from "../../../lib/security/session.ts";
import { parseQuery } from "../../../lib/validation/parse.ts";
import { listActivity, listActivitySchema } from "../../../modules/activity/service.ts";

export const GET = route(async (request) => {
  const { supabase, user } = await requireUser();
  rateLimit(`activity-read:${user.id}`, 120, 60_000);
  return ok(await listActivity(supabase, user.id, parseQuery(request, listActivitySchema)));
});

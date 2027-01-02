import { route } from "../../../../../lib/api/handler.ts";
import { ok } from "../../../../../lib/api/response.ts";
import { rateLimit } from "../../../../../lib/security/rate-limit.ts";
import { requireUser } from "../../../../../lib/security/session.ts";
import { parse, parseQuery, uuid } from "../../../../../lib/validation/parse.ts";
import { getFamilySummary, rangeQuerySchema } from "../../../../../modules/analytics/service.ts";

export const GET = route<{ familyId: string }>(async (request, params) => {
  const { supabase, user } = await requireUser();
  rateLimit(`analytics:${user.id}`, 60, 60_000);
  const familyId = parse(uuid, params.familyId);
  return ok(await getFamilySummary(supabase, user.id, familyId, parseQuery(request, rangeQuerySchema)));
});

import { route } from "../../../../lib/api/handler.ts";
import { ok } from "../../../../lib/api/response.ts";
import { rateLimit } from "../../../../lib/security/rate-limit.ts";
import { requireUser } from "../../../../lib/security/session.ts";
import { parse, uuid } from "../../../../lib/validation/parse.ts";
import { getActivity } from "../../../../modules/activity/service.ts";

export const GET = route<{ activityId: string }>(async (_request, params) => {
  const { supabase, user } = await requireUser();
  rateLimit(`activity-read:${user.id}`, 120, 60_000);
  return ok(await getActivity(supabase, user.id, parse(uuid, params.activityId)));
});

import { route } from "../../../../../../lib/api/handler.ts";
import { ok } from "../../../../../../lib/api/response.ts";
import { rateLimit } from "../../../../../../lib/security/rate-limit.ts";
import { requireUser } from "../../../../../../lib/security/session.ts";
import { parse, parseBody, uuid } from "../../../../../../lib/validation/parse.ts";
import { scheduleSchema } from "../../../../../../modules/rules/schemas.ts";
import { removeSchedule, updateSchedule } from "../../../../../../modules/rules/service.ts";

type Params = { ruleId: string; scheduleId: string };

/** Replaces the whole schedule: all four fields are required. */
export const PATCH = route<Params>(async (request, params) => {
  const { supabase, user } = await requireUser();
  rateLimit(`rule-write:${user.id}`, 60, 60_000);
  const ruleId = parse(uuid, params.ruleId);
  const scheduleId = parse(uuid, params.scheduleId);
  await updateSchedule(supabase, user.id, ruleId, scheduleId, await parseBody(request, scheduleSchema));
  return ok(null, "Schedule updated");
});

export const DELETE = route<Params>(async (_request, params) => {
  const { supabase, user } = await requireUser();
  rateLimit(`rule-write:${user.id}`, 60, 60_000);
  await removeSchedule(supabase, user.id, parse(uuid, params.ruleId), parse(uuid, params.scheduleId));
  return ok(null, "Schedule removed");
});

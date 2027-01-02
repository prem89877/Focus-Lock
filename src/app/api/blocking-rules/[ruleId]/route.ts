import { route } from "../../../../lib/api/handler.ts";
import { ok } from "../../../../lib/api/response.ts";
import { rateLimit } from "../../../../lib/security/rate-limit.ts";
import { requireUser } from "../../../../lib/security/session.ts";
import { parse, parseBody, uuid } from "../../../../lib/validation/parse.ts";
import { updateRuleSchema } from "../../../../modules/rules/schemas.ts";
import { deleteRule, getRule, updateRule } from "../../../../modules/rules/service.ts";

type Params = { ruleId: string };

export const GET = route<Params>(async (_request, params) => {
  const { supabase } = await requireUser();
  return ok(await getRule(supabase, parse(uuid, params.ruleId)));
});

export const PATCH = route<Params>(async (request, params) => {
  const { supabase, user } = await requireUser();
  rateLimit(`rule-write:${user.id}`, 60, 60_000);
  const ruleId = parse(uuid, params.ruleId);
  return ok(await updateRule(supabase, user.id, ruleId, await parseBody(request, updateRuleSchema)), "Rule updated");
});

export const DELETE = route<Params>(async (_request, params) => {
  const { supabase, user } = await requireUser();
  rateLimit(`rule-write:${user.id}`, 60, 60_000);
  await deleteRule(supabase, user.id, parse(uuid, params.ruleId));
  return ok(null, "Rule deleted");
});

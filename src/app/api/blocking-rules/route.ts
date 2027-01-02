import { route } from "../../../lib/api/handler.ts";
import { ok } from "../../../lib/api/response.ts";
import { rateLimit } from "../../../lib/security/rate-limit.ts";
import { requireUser } from "../../../lib/security/session.ts";
import { parseBody, parseQuery } from "../../../lib/validation/parse.ts";
import { createRuleSchema, listRulesSchema } from "../../../modules/rules/schemas.ts";
import { createRule, listRules } from "../../../modules/rules/service.ts";

export const GET = route(async (request) => {
  const { supabase, user } = await requireUser();
  return ok(await listRules(supabase, user.id, parseQuery(request, listRulesSchema)));
});

export const POST = route(async (request) => {
  const { supabase, user } = await requireUser();
  rateLimit(`rule-write:${user.id}`, 60, 60_000);
  return ok(await createRule(supabase, user.id, await parseBody(request, createRuleSchema)), "Rule created", 201);
});

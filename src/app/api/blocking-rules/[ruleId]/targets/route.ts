import { route } from "../../../../../lib/api/handler.ts";
import { ok } from "../../../../../lib/api/response.ts";
import { pageSchema } from "../../../../../lib/api/pagination.ts";
import { rateLimit } from "../../../../../lib/security/rate-limit.ts";
import { requireUser } from "../../../../../lib/security/session.ts";
import { parse, parseBody, parseQuery, uuid } from "../../../../../lib/validation/parse.ts";
import { createTargetSchema } from "../../../../../modules/rules/schemas.ts";
import { addTarget, listTargets } from "../../../../../modules/rules/service.ts";

type Params = { ruleId: string };

export const GET = route<Params>(async (request, params) => {
  const { supabase } = await requireUser();
  return ok(await listTargets(supabase, parse(uuid, params.ruleId), parseQuery(request, pageSchema)));
});

export const POST = route<Params>(async (request, params) => {
  const { supabase, user } = await requireUser();
  rateLimit(`rule-write:${user.id}`, 60, 60_000);
  const ruleId = parse(uuid, params.ruleId);
  return ok(await addTarget(supabase, user.id, ruleId, await parseBody(request, createTargetSchema)), "Target added", 201);
});

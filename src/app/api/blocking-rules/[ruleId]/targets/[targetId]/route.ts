import { route } from "../../../../../../lib/api/handler.ts";
import { ok } from "../../../../../../lib/api/response.ts";
import { rateLimit } from "../../../../../../lib/security/rate-limit.ts";
import { requireUser } from "../../../../../../lib/security/session.ts";
import { parse, uuid } from "../../../../../../lib/validation/parse.ts";
import { removeTarget } from "../../../../../../modules/rules/service.ts";

export const DELETE = route<{ ruleId: string; targetId: string }>(async (_request, params) => {
  const { supabase, user } = await requireUser();
  rateLimit(`rule-write:${user.id}`, 60, 60_000);
  await removeTarget(supabase, user.id, parse(uuid, params.ruleId), parse(uuid, params.targetId));
  return ok(null, "Target removed");
});

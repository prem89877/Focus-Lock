import { route } from "../../../../../lib/api/handler.ts";
import { ok } from "../../../../../lib/api/response.ts";
import { requireUser } from "../../../../../lib/security/session.ts";
import { rateLimit } from "../../../../../lib/security/rate-limit.ts";
import { parse, parseBody, uuid } from "../../../../../lib/validation/parse.ts";
import { getUnlockPolicy, setUnlockPolicy, unlockPolicySchema } from "../../../../../modules/unlocks/service.ts";

export const GET = route<{ ruleId: string }>(async (_request, params) => {
  const { supabase } = await requireUser();
  return ok(await getUnlockPolicy(supabase, parse(uuid, params.ruleId)));
});

export const PUT = route<{ ruleId: string }>(async (request, params) => {
  const { supabase, user } = await requireUser();
  rateLimit(`rule-write:${user.id}`, 60, 60_000);
  const ruleId = parse(uuid, params.ruleId);
  const input = await parseBody(request, unlockPolicySchema);
  return ok(await setUnlockPolicy(supabase, ruleId, input), "Unlock policy updated");
});

import { route } from "../../../../../lib/api/handler.ts";
import { ok } from "../../../../../lib/api/response.ts";
import { requireUser } from "../../../../../lib/security/session.ts";
import { parse, uuid } from "../../../../../lib/validation/parse.ts";
import { getFamilySubscription } from "../../../../../modules/subscriptions/service.ts";

export const GET = route<{ familyId: string }>(async (_request, params) => {
  const { supabase, user } = await requireUser();
  const id = parse(uuid, params.familyId);
  return ok(await getFamilySubscription(supabase, user.id, id));
});

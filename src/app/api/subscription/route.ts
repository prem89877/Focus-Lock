import { route } from "../../../lib/api/handler.ts";
import { ok } from "../../../lib/api/response.ts";
import { requireUser } from "../../../lib/security/session.ts";
import { getPersonalSubscription } from "../../../modules/subscriptions/service.ts";

export const GET = route(async () => {
  const { supabase, user } = await requireUser();
  return ok(await getPersonalSubscription(supabase, user.id));
});

import { route } from "../../../../../lib/api/handler.ts";
import { ok } from "../../../../../lib/api/response.ts";
import { requireUser } from "../../../../../lib/security/session.ts";
import { rateLimit } from "../../../../../lib/security/rate-limit.ts";
import { parse, uuid } from "../../../../../lib/validation/parse.ts";
import { cancelSubscription } from "../../../../../modules/subscriptions/service.ts";

export const POST = route<{ subscriptionId: string }>(async (_request, params) => {
  const { supabase, user } = await requireUser();
  rateLimit(`subscription-write:${user.id}`, 10, 60_000);
  const id = parse(uuid, params.subscriptionId);
  await cancelSubscription(supabase, id);
  return ok(null, "Cancellation recorded");
});

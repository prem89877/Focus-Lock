import { route } from "../../../../../lib/api/handler.ts";
import { ok } from "../../../../../lib/api/response.ts";
import { clientIp, rateLimit } from "../../../../../lib/security/rate-limit.ts";
import { requireUser } from "../../../../../lib/security/session.ts";
import { acceptInvitation } from "../../../../../modules/families/service.ts";

export const POST = route<{ token: string }>(async (request, params) => {
  rateLimit(`accept-ip:${clientIp(request)}`, 30, 15 * 60_000);
  const { supabase, user } = await requireUser();
  rateLimit(`accept-user:${user.id}`, 10, 15 * 60_000);
  return ok(await acceptInvitation(supabase, params.token), "Invitation accepted");
});

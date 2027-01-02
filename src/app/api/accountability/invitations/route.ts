import { route } from "../../../../lib/api/handler.ts";
import { ok } from "../../../../lib/api/response.ts";
import { requireUser } from "../../../../lib/security/session.ts";
import { rateLimit } from "../../../../lib/security/rate-limit.ts";
import { parseBody } from "../../../../lib/validation/parse.ts";
import { invitePartner, inviteSchema } from "../../../../modules/accountability/service.ts";

export const POST = route(async (request) => {
  const { supabase, user } = await requireUser();
  rateLimit(`partner-invite:${user.id}`, 10, 60 * 60_000);
  const { email } = await parseBody(request, inviteSchema);
  return ok(await invitePartner(supabase, user, email), "Invitation created", 201);
});

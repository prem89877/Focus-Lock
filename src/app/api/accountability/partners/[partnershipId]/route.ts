import { route } from "../../../../../lib/api/handler.ts";
import { ok } from "../../../../../lib/api/response.ts";
import { requireUser } from "../../../../../lib/security/session.ts";
import { rateLimit } from "../../../../../lib/security/rate-limit.ts";
import { parse, uuid } from "../../../../../lib/validation/parse.ts";
import { revokePartnership } from "../../../../../modules/accountability/service.ts";

export const DELETE = route<{ partnershipId: string }>(async (_request, params) => {
  const { supabase, user } = await requireUser();
  rateLimit(`partner-write:${user.id}`, 20, 60_000);
  const id = parse(uuid, params.partnershipId);
  await revokePartnership(supabase, id);
  return ok(null, "Partnership revoked");
});

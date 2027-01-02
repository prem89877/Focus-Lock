import { route } from "../../../../../lib/api/handler.ts";
import { ok } from "../../../../../lib/api/response.ts";
import { requireUser } from "../../../../../lib/security/session.ts";
import { rateLimit } from "../../../../../lib/security/rate-limit.ts";
import { parse, parseBody, uuid } from "../../../../../lib/validation/parse.ts";
import { revokeSchema, revokeUnlock } from "../../../../../modules/unlocks/service.ts";

export const POST = route<{ requestId: string }>(async (request, params) => {
  const { supabase, user } = await requireUser();
  rateLimit(`unlock-write:${user.id}`, 20, 60_000);
  const id = parse(uuid, params.requestId);
  const { reasonCode } = await parseBody(request, revokeSchema);
  await revokeUnlock(supabase, id, reasonCode);
  return ok(null, "Unlock revoked");
});

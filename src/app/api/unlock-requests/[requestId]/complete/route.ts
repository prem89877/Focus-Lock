import { route } from "../../../../../lib/api/handler.ts";
import { ok } from "../../../../../lib/api/response.ts";
import { requireUser } from "../../../../../lib/security/session.ts";
import { rateLimit } from "../../../../../lib/security/rate-limit.ts";
import { parse, uuid } from "../../../../../lib/validation/parse.ts";
import { completeCooldown } from "../../../../../modules/unlocks/service.ts";

export const POST = route<{ requestId: string }>(async (_request, params) => {
  const { supabase, user } = await requireUser();
  rateLimit(`unlock-write:${user.id}`, 20, 60_000);
  const id = parse(uuid, params.requestId);
  return ok(await completeCooldown(supabase, id), "Cooldown processed");
});

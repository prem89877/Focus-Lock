import { route } from "../../../lib/api/handler.ts";
import { ok } from "../../../lib/api/response.ts";
import { requireUser } from "../../../lib/security/session.ts";
import { rateLimit } from "../../../lib/security/rate-limit.ts";
import { parseBody, parseQuery } from "../../../lib/validation/parse.ts";
import { createUnlock, createUnlockSchema, listUnlocks, listUnlocksSchema } from "../../../modules/unlocks/service.ts";

export const GET = route(async (request) => {
  const { supabase, user } = await requireUser();
  return ok(await listUnlocks(supabase, user.id, parseQuery(request, listUnlocksSchema)));
});

export const POST = route(async (request) => {
  const { supabase, user } = await requireUser();
  rateLimit(`unlock-create:${user.id}`, 10, 60_000);
  const input = await parseBody(request, createUnlockSchema);
  return ok(await createUnlock(supabase, user.id, input), "Unlock requested", 201);
});

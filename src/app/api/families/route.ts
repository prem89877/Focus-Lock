import { route } from "../../../lib/api/handler.ts";
import { ok } from "../../../lib/api/response.ts";
import { rateLimit } from "../../../lib/security/rate-limit.ts";
import { requireUser } from "../../../lib/security/session.ts";
import { parseBody } from "../../../lib/validation/parse.ts";
import { createFamily, createFamilySchema, listFamilies } from "../../../modules/families/service.ts";

export const GET = route(async () => {
  const { supabase, user } = await requireUser();
  return ok(await listFamilies(supabase, user.id));
});

export const POST = route(async (request) => {
  const { supabase, user } = await requireUser();
  rateLimit(`family-create:${user.id}`, 5, 60 * 60_000);
  const { name } = await parseBody(request, createFamilySchema);
  return ok(await createFamily(supabase, name), "Family created", 201);
});

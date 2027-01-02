import { route } from "../../../lib/api/handler.ts";
import { ok } from "../../../lib/api/response.ts";
import { requireUser } from "../../../lib/security/session.ts";
import { parseBody } from "../../../lib/validation/parse.ts";
import { getProfile, updateProfile, updateProfileSchema } from "../../../modules/profile/service.ts";

export const GET = route(async () => {
  const { supabase, user } = await requireUser();
  return ok(await getProfile(supabase, user.id));
});

export const PATCH = route(async (request) => {
  const { supabase, user } = await requireUser();
  const input = await parseBody(request, updateProfileSchema);
  return ok(await updateProfile(supabase, user.id, input), "Profile updated");
});

import { route } from "../../../../../lib/api/handler.ts";
import { ok } from "../../../../../lib/api/response.ts";
import { requireUser } from "../../../../../lib/security/session.ts";
import { parse, uuid } from "../../../../../lib/validation/parse.ts";
import { listMembers } from "../../../../../modules/families/service.ts";

/** A family has at most six active members, so no pagination is needed. */
export const GET = route<{ familyId: string }>(async (_request, params) => {
  const { supabase, user } = await requireUser();
  return ok(await listMembers(supabase, user.id, parse(uuid, params.familyId)));
});

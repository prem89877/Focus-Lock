import { route } from "../../../../../../lib/api/handler.ts";
import { ok } from "../../../../../../lib/api/response.ts";
import { requireUser } from "../../../../../../lib/security/session.ts";
import { parse, parseBody, uuid } from "../../../../../../lib/validation/parse.ts";
import { changeMemberRole, changeRoleSchema, removeMember } from "../../../../../../modules/families/service.ts";

type Params = { familyId: string; userId: string };

export const PATCH = route<Params>(async (request, params) => {
  const { supabase, user } = await requireUser();
  const { role } = await parseBody(request, changeRoleSchema);
  await changeMemberRole(supabase, user.id, parse(uuid, params.familyId), parse(uuid, params.userId), role);
  return ok(null, "Role updated");
});

export const DELETE = route<Params>(async (_request, params) => {
  const { supabase, user } = await requireUser();
  await removeMember(supabase, user.id, parse(uuid, params.familyId), parse(uuid, params.userId));
  return ok(null, "Member removed");
});

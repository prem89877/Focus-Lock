import { route } from "../../../../../../lib/api/handler.ts";
import { ok } from "../../../../../../lib/api/response.ts";
import { requireUser } from "../../../../../../lib/security/session.ts";
import { parse, uuid } from "../../../../../../lib/validation/parse.ts";
import { revokeInvitation } from "../../../../../../modules/families/service.ts";

export const DELETE = route<{ familyId: string; invitationId: string }>(async (_request, params) => {
  const { supabase, user } = await requireUser();
  await revokeInvitation(supabase, user.id, parse(uuid, params.familyId), parse(uuid, params.invitationId));
  return ok(null, "Invitation revoked");
});

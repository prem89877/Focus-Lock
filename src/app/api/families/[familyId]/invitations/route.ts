import { route } from "../../../../../lib/api/handler.ts";
import { ok } from "../../../../../lib/api/response.ts";
import { rateLimit } from "../../../../../lib/security/rate-limit.ts";
import { requireUser } from "../../../../../lib/security/session.ts";
import { parse, parseBody, uuid } from "../../../../../lib/validation/parse.ts";
import { createInvitation, createInvitationSchema, listInvitations } from "../../../../../modules/families/service.ts";

export const GET = route<{ familyId: string }>(async (_request, params) => {
  const { supabase, user } = await requireUser();
  return ok(await listInvitations(supabase, user.id, parse(uuid, params.familyId)));
});

export const POST = route<{ familyId: string }>(async (request, params) => {
  const { supabase, user } = await requireUser();
  rateLimit(`invite:${user.id}`, 10, 60 * 60_000);
  const familyId = parse(uuid, params.familyId);
  const { email } = await parseBody(request, createInvitationSchema);
  return ok(await createInvitation(supabase, user.id, familyId, email), "Invitation created", 201);
});

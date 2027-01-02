import { route } from "../../../../lib/api/handler.ts";
import { ok } from "../../../../lib/api/response.ts";
import { requireUser } from "../../../../lib/security/session.ts";
import { parse, uuid } from "../../../../lib/validation/parse.ts";
import { getUnlock } from "../../../../modules/unlocks/service.ts";

export const GET = route<{ requestId: string }>(async (_request, params) => {
  const { supabase, user } = await requireUser();
  const id = parse(uuid, params.requestId);
  return ok(await getUnlock(supabase, user.id, id));
});

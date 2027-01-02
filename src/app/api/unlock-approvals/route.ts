import { route } from "../../../lib/api/handler.ts";
import { ok } from "../../../lib/api/response.ts";
import { requireUser } from "../../../lib/security/session.ts";
import { listApprovals } from "../../../modules/unlocks/service.ts";

export const GET = route(async () => {
  const { supabase } = await requireUser();
  return ok(await listApprovals(supabase));
});

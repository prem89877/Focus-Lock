import { route } from "../../../../lib/api/handler.ts";
import { ok } from "../../../../lib/api/response.ts";
import { requireUser } from "../../../../lib/security/session.ts";
import { parseQuery } from "../../../../lib/validation/parse.ts";
import { listPartners, listPartnersSchema } from "../../../../modules/accountability/service.ts";

export const GET = route(async (request) => {
  const { supabase } = await requireUser();
  return ok(await listPartners(supabase, parseQuery(request, listPartnersSchema)));
});

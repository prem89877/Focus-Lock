import { route } from "../../../lib/api/handler.ts";
import { ok } from "../../../lib/api/response.ts";
import { requireUser } from "../../../lib/security/session.ts";
import { pageSchema } from "../../../lib/api/pagination.ts";
import { parseQuery } from "../../../lib/validation/parse.ts";
import { listCategories } from "../../../modules/categories/service.ts";

export const GET = route(async (request) => {
  const { supabase } = await requireUser();
  return ok(await listCategories(supabase, parseQuery(request, pageSchema)));
});

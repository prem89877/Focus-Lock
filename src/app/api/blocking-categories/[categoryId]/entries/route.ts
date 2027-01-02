import { route } from "../../../../../lib/api/handler.ts";
import { ok } from "../../../../../lib/api/response.ts";
import { requireUser } from "../../../../../lib/security/session.ts";
import { parse, parseQuery, uuid } from "../../../../../lib/validation/parse.ts";
import { listCategoryEntries, listEntriesSchema } from "../../../../../modules/categories/service.ts";

export const GET = route<{ categoryId: string }>(async (request, params) => {
  const { supabase } = await requireUser();
  const categoryId = parse(uuid, params.categoryId);
  return ok(await listCategoryEntries(supabase, categoryId, parseQuery(request, listEntriesSchema)));
});

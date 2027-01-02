import { route } from "../../../../lib/api/handler.ts";
import { ok } from "../../../../lib/api/response.ts";
import { requireUser } from "../../../../lib/security/session.ts";
import { parse, uuid } from "../../../../lib/validation/parse.ts";
import { getCategory } from "../../../../modules/categories/service.ts";

export const GET = route<{ categoryId: string }>(async (_request, params) => {
  const { supabase } = await requireUser();
  return ok(await getCategory(supabase, parse(uuid, params.categoryId)));
});

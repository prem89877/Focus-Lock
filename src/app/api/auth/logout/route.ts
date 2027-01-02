import { route } from "../../../../lib/api/handler.ts";
import { ok } from "../../../../lib/api/response.ts";
import { createClient } from "../../../../lib/supabase/server.ts";
import { logout } from "../../../../modules/auth/service.ts";

export const POST = route(async () => {
  await logout(await createClient());
  return ok(null, "Signed out");
});

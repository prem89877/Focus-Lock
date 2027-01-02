import { route } from "../../../../lib/api/handler.ts";
import { ok } from "../../../../lib/api/response.ts";
import { clientIp, rateLimit } from "../../../../lib/security/rate-limit.ts";
import { createClient } from "../../../../lib/supabase/server.ts";
import { parseBody } from "../../../../lib/validation/parse.ts";
import { passwordUpdateSchema, updatePassword } from "../../../../modules/auth/service.ts";

/** Sets a new password inside a recovery session. */
export const POST = route(async (request) => {
  rateLimit(`password:${clientIp(request)}`, 10, 60 * 60_000);
  const { password } = await parseBody(request, passwordUpdateSchema);
  await updatePassword(await createClient(), password);
  return ok(null, "Password updated");
});

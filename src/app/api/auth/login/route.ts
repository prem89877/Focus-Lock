import { route } from "../../../../lib/api/handler.ts";
import { ok } from "../../../../lib/api/response.ts";
import { clientIp, rateLimit } from "../../../../lib/security/rate-limit.ts";
import { createClient } from "../../../../lib/supabase/server.ts";
import { parseBody } from "../../../../lib/validation/parse.ts";
import { login, loginSchema } from "../../../../modules/auth/service.ts";

const WINDOW = 15 * 60_000;

export const POST = route(async (request) => {
  rateLimit(`login-ip:${clientIp(request)}`, 20, WINDOW);
  const input = await parseBody(request, loginSchema);
  rateLimit(`login-email:${input.email}`, 10, WINDOW);
  return ok(await login(await createClient(), input), "Signed in");
});

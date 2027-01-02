import { getAppUrl } from "../../../../config/env.ts";
import { route } from "../../../../lib/api/handler.ts";
import { ok } from "../../../../lib/api/response.ts";
import { clientIp, rateLimit } from "../../../../lib/security/rate-limit.ts";
import { createClient } from "../../../../lib/supabase/server.ts";
import { parseBody } from "../../../../lib/validation/parse.ts";
import { register, registerSchema } from "../../../../modules/auth/service.ts";

export const POST = route(async (request) => {
  rateLimit(`register:${clientIp(request)}`, 5, 60 * 60_000);
  const input = await parseBody(request, registerSchema);
  await register(await createClient(), input, getAppUrl());
  return ok(null, "Check your email to verify your account");
});

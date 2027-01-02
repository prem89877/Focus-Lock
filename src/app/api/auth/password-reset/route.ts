import { getAppUrl } from "../../../../config/env.ts";
import { route } from "../../../../lib/api/handler.ts";
import { ok } from "../../../../lib/api/response.ts";
import { clientIp, rateLimit } from "../../../../lib/security/rate-limit.ts";
import { createClient } from "../../../../lib/supabase/server.ts";
import { parseBody } from "../../../../lib/validation/parse.ts";
import { passwordResetSchema, requestPasswordReset } from "../../../../modules/auth/service.ts";

export const POST = route(async (request) => {
  rateLimit(`reset-ip:${clientIp(request)}`, 5, 60 * 60_000);
  const { email } = await parseBody(request, passwordResetSchema);
  await requestPasswordReset(await createClient(), email, getAppUrl());
  return ok(null, "If the account exists, a reset link has been sent");
});

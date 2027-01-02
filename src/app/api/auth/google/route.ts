import { NextResponse } from "next/server";

import { getAppUrl } from "../../../../config/env.ts";
import { route } from "../../../../lib/api/handler.ts";
import { clientIp, rateLimit } from "../../../../lib/security/rate-limit.ts";
import { createClient } from "../../../../lib/supabase/server.ts";
import { startGoogleSignIn } from "../../../../modules/auth/service.ts";

export const GET = route(async (request) => {
  rateLimit(`oauth:${clientIp(request)}`, 20, 15 * 60_000);
  const next = new URL(request.url).searchParams.get("next");
  return NextResponse.redirect(await startGoogleSignIn(await createClient(), getAppUrl(), next));
});

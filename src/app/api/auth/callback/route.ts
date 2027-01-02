import { NextResponse } from "next/server";

import { getAppUrl } from "../../../../config/env.ts";
import { route } from "../../../../lib/api/handler.ts";
import { clientIp, rateLimit } from "../../../../lib/security/rate-limit.ts";
import { createClient } from "../../../../lib/supabase/server.ts";
import { handleCallback } from "../../../../modules/auth/service.ts";

/** Landing point for OAuth, email verification and password recovery links (PKCE code). */
export const GET = route(async (request) => {
  rateLimit(`callback:${clientIp(request)}`, 30, 15 * 60_000);
  const params = new URL(request.url).searchParams;
  return NextResponse.redirect(await handleCallback(await createClient(), params, getAppUrl()));
});

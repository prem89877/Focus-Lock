import "server-only";

import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

import { getPublicEnv, type PublicEnv } from "../../config/env.ts";
import type { Database } from "../../types/database.types.ts";

/** Refreshes the auth session cookies. It does not authorize anything. */
export async function updateSession(request: NextRequest) {
  let response = NextResponse.next({ request });

  let env: PublicEnv;
  try {
    env = getPublicEnv();
  } catch {
    // Unconfigured: let pages load; Supabase clients report the clear error when used.
    return response;
  }

  const supabase = createServerClient<Database>(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll(cookiesToSet, headers) {
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
        response = NextResponse.next({ request });
        cookiesToSet.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
        Object.entries(headers ?? {}).forEach(([key, value]) => response.headers.set(key, value));
      },
    },
  });

  await supabase.auth.getClaims();
  return response;
}

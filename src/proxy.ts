import { NextResponse, type NextRequest } from "next/server";

import { guardRedirect } from "./config/routes.ts";
import { updateSession } from "./lib/supabase/proxy.ts";

export async function proxy(request: NextRequest) {
  const { response, signedIn } = await updateSession(request);
  const target = guardRedirect(request.nextUrl.pathname, request.nextUrl.search, signedIn);
  if (!target) return response;
  const redirect = NextResponse.redirect(new URL(target, request.url));
  // Keep any refreshed or cleared session cookies.
  response.cookies.getAll().forEach((cookie) => redirect.cookies.set(cookie));
  return redirect;
}

export const config = {
  matcher: ["/((?!api/health|_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)"],
};

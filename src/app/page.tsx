import { redirect } from "next/navigation";

import { ROUTES } from "../config/routes.ts";
import { getSessionUser } from "../features/auth/session.ts";

export const dynamic = "force-dynamic";

/** The auth callback reports failures on "/", so they are forwarded to the login page. */
export default async function HomePage({ searchParams }: { searchParams: Promise<{ auth_error?: string }> }) {
  const { auth_error: error } = await searchParams;
  if (await getSessionUser()) redirect(ROUTES.dashboard);
  redirect(error ? `${ROUTES.login}?auth_error=${encodeURIComponent(error)}` : ROUTES.login);
}

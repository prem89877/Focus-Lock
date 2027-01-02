import { redirect } from "next/navigation";

import { ROUTES } from "../../../config/routes.ts";
import { LoginForm } from "../../../features/auth/forms.tsx";
import { callbackMessage } from "../../../features/auth/messages.ts";
import { getSessionUser } from "../../../features/auth/session.ts";
import { safeRedirectPath } from "../../../lib/security/redirect.ts";

export const metadata = { title: "Sign in · FocusLock" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string; auth_error?: string }> }) {
  const params = await searchParams;
  const next = safeRedirectPath(params.next, ROUTES.dashboard);
  if (await getSessionUser()) redirect(next);
  return (
    <>
      <h1>Sign in</h1>
      <LoginForm next={next} notice={callbackMessage(params.auth_error)} />
    </>
  );
}

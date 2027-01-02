import { redirect } from "next/navigation";

import { ROUTES } from "../../../config/routes.ts";
import { getSessionUser } from "../../../features/auth/session.ts";
import { SettingsPage } from "../../../features/settings/settings-page.tsx";

export const metadata = { title: "Settings · FocusLock" };

export default async function Page() {
  const user = await getSessionUser();
  if (!user) redirect(ROUTES.login);
  const providers: unknown = user.app_metadata?.providers;
  return (
    <SettingsPage
      email={user.email ?? ""}
      providers={Array.isArray(providers) ? providers.filter((p): p is string => typeof p === "string") : []}
      emailVerified={!!user.email_confirmed_at}
      lastSignInAt={user.last_sign_in_at ?? null}
    />
  );
}

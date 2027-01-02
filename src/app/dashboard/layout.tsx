import { redirect } from "next/navigation";
import type { ReactNode } from "react";

import { ThemeToggle } from "../../components/ui/theme-toggle.tsx";
import { ROUTES } from "../../config/routes.ts";
import { LogoutButton } from "../../features/auth/logout-button.tsx";
import { getSessionUser } from "../../features/auth/session.ts";

export const dynamic = "force-dynamic";

export default async function DashboardLayout({ children }: { children: ReactNode }) {
  const user = await getSessionUser();
  if (!user) redirect(ROUTES.login);
  return (
    <div className="shell">
      <header>
        <p className="brand">FocusLock</p>
        <span>{user.email}</span>
        <ThemeToggle />
        <LogoutButton />
      </header>
      <main>{children}</main>
    </div>
  );
}

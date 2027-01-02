import { redirect } from "next/navigation";
import type { ReactNode } from "react";

import { AppShell } from "../../components/app/app-shell.tsx";
import { ROUTES } from "../../config/routes.ts";
import { getSessionUser } from "../../features/auth/session.ts";
import "./dashboard.css";
import "./phase3.css";
import "./phase4.css";
import "./phase5.css";

export const dynamic = "force-dynamic";

export default async function DashboardLayout({ children }: { children: ReactNode }) {
  const user = await getSessionUser();
  if (!user) redirect(ROUTES.login);
  return <AppShell email={user.email ?? "Signed in"}>{children}</AppShell>;
}

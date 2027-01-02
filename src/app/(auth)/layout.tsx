import type { ReactNode } from "react";

import { ThemeToggle } from "../../components/ui/theme-toggle.tsx";

export const dynamic = "force-dynamic";

export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <main className="auth">
      <p className="brand">FocusLock</p>
      <section className="panel">{children}</section>
      <ThemeToggle />
    </main>
  );
}

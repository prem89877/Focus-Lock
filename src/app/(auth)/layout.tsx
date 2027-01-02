import type { ReactNode } from "react";

export const dynamic = "force-dynamic";

export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <main className="auth">
      <p className="brand">FocusLock</p>
      <section className="panel">{children}</section>
    </main>
  );
}

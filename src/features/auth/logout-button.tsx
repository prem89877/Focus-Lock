"use client";

import { useState } from "react";

import { ROUTES } from "../../config/routes.ts";
import { logout } from "../../services/auth.ts";

export function LogoutButton() {
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  async function signOut() {
    setPending(true);
    setFailed(false);
    try {
      await logout();
      window.location.assign(ROUTES.login);
    } catch {
      setFailed(true);
      setPending(false);
    }
  }
  return (
    <div>
      <button className="button secondary" type="button" disabled={pending} onClick={signOut}>
        {pending ? "Signing out…" : "Sign out"}
      </button>
      {failed && <p role="alert">Could not sign out. Try again.</p>}
    </div>
  );
}

import { requireUser } from "../../lib/security/session.ts";

/** Server-verified user, or null when signed out, expired or unconfigured. */
export async function getSessionUser() {
  try {
    return (await requireUser()).user;
  } catch {
    return null;
  }
}

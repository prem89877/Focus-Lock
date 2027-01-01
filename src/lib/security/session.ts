import "server-only";

import { createClient } from "../supabase/server.ts";
import { getVerifiedUser } from "./auth.ts";

/** Server-side session verification for route handlers and server components. */
export async function requireUser() {
  const supabase = await createClient();
  const user = await getVerifiedUser(supabase);
  return { supabase, user };
}

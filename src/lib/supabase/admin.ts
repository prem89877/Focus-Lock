import "server-only";

import { createClient } from "@supabase/supabase-js";

import { getPublicEnv, getServiceRoleKey } from "../../config/env.ts";
import type { Database } from "../../types/database.types.ts";

/**
 * Privileged client that bypasses RLS. Use it only for the service_role-only device credential
 * functions, and only after the signed-in user has been authorized for the device.
 */
export function createAdminClient() {
  return createClient<Database>(getPublicEnv().NEXT_PUBLIC_SUPABASE_URL, getServiceRoleKey(), {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

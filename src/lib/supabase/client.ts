import { createBrowserClient } from "@supabase/ssr";

import { getPublicEnv } from "../../config/env.ts";
import type { Database } from "../../types/database.types.ts";

/** Browser client: public URL and anon/publishable key only. RLS applies. */
export function createClient() {
  const env = getPublicEnv();
  return createBrowserClient<Database>(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
}

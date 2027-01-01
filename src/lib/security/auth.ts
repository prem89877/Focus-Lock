import type { SupabaseClient, User } from "@supabase/supabase-js";

import { AppError } from "../errors/app-error.ts";

/**
 * Returns the user verified by the Supabase Auth server. Never derive identity from
 * IDs sent by the browser or from the unverified getSession() result.
 */
export async function getVerifiedUser(supabase: Pick<SupabaseClient, "auth">): Promise<User> {
  const { data, error } = await supabase.auth.getUser();
  if (error && (error.name === "AuthRetryableFetchError" || (error.status ?? 0) >= 500)) {
    throw new AppError("INTERNAL_ERROR", "Authentication is temporarily unavailable");
  }
  if (error || !data.user) {
    throw new AppError("AUTHENTICATION_ERROR", "Authentication required");
  }
  return data.user;
}

/** Ownership check in addition to RLS, never a replacement for it. */
export function assertOwner(userId: string, ownerId: string | null | undefined): void {
  if (!ownerId || ownerId !== userId) {
    throw new AppError("AUTHORIZATION_ERROR", "You do not have access to this resource");
  }
}

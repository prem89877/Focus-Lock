import { z } from "zod";

import { AppError } from "../../lib/errors/app-error.ts";
import { getVerifiedUser } from "../../lib/security/auth.ts";
import { safeRedirectPath } from "../../lib/security/redirect.ts";
import type { Db } from "../../lib/supabase/types.ts";

const email = z.string().trim().toLowerCase().pipe(z.email().max(254));
// Supabase Auth hashes with bcrypt, which only reads the first 72 bytes.
const newPassword = z
  .string()
  .min(8)
  .refine((value) => new TextEncoder().encode(value).length <= 72, "must be at most 72 bytes");
const matching = (data: { password: string; confirmPassword: string }) => data.password === data.confirmPassword;
const mismatch = { path: ["confirmPassword"], message: "Passwords do not match" };

export const registerSchema = z
  .strictObject({ email, password: newPassword, confirmPassword: z.string() })
  .refine(matching, mismatch);
export const loginSchema = z.strictObject({ email, password: z.string().min(1).max(200) });
export const passwordResetSchema = z.strictObject({ email });
export const passwordUpdateSchema = z
  .strictObject({ password: newPassword, confirmPassword: z.string() })
  .refine(matching, mismatch);

const RECOVERY_WINDOW_SECONDS = 15 * 60;

type Client = Pick<Db, "auth">;
type AuthFailure = { name?: string; status?: number; code?: string };

function isOutage(error: AuthFailure): boolean {
  return error.name === "AuthRetryableFetchError" || (error.status ?? 0) >= 500;
}

const unavailable = () => new AppError("INTERNAL_ERROR", "Authentication is temporarily unavailable");
const tooMany = () => new AppError("RATE_LIMITED", "Too many requests, please try again later");

export async function register(client: Client, input: z.infer<typeof registerSchema>, appUrl: string) {
  const { error } = await client.auth.signUp({
    email: input.email,
    password: input.password,
    options: { emailRedirectTo: `${appUrl}/api/auth/callback` },
  });
  if (!error) return;
  // An existing account gets the same answer as a new one, so addresses cannot be probed.
  if (error.code === "user_already_exists" || error.code === "email_exists") return;
  if (isOutage(error)) throw unavailable();
  if (error.status === 429) throw tooMany();
  if (error.code === "weak_password") throw new AppError("VALIDATION_ERROR", "Password is too weak");
  if (error.code === "signup_disabled") throw new AppError("AUTHORIZATION_ERROR", "Registration is disabled");
  throw new AppError("VALIDATION_ERROR", "Registration could not be completed");
}

export async function login(client: Client, input: z.infer<typeof loginSchema>) {
  const { data, error } = await client.auth.signInWithPassword(input);
  if (error) {
    if (isOutage(error)) throw unavailable();
    if (error.status === 429) throw tooMany();
    if (error.code === "email_not_confirmed") {
      throw new AppError("AUTHORIZATION_ERROR", "Email address is not verified");
    }
    throw new AppError("AUTHENTICATION_ERROR", "Invalid email or password");
  }
  return { userId: data.user.id };
}

/** Ends this session only. An expired or missing session counts as logged out. */
export async function logout(client: Client) {
  const { error } = await client.auth.signOut({ scope: "local" });
  if (error && isOutage(error)) throw unavailable();
}

export async function requestPasswordReset(client: Client, address: string, appUrl: string) {
  const { error } = await client.auth.resetPasswordForEmail(address, {
    redirectTo: `${appUrl}/api/auth/callback?next=/reset-password`,
  });
  // Client errors (including per-address throttling) would reveal whether the account exists.
  if (error && isOutage(error)) throw unavailable();
}

/** Allowed only in a session that was recently created by a password recovery link. */
export async function updatePassword(client: Client, password: string, nowMs = Date.now()) {
  await getVerifiedUser(client);
  const { data, error: claimsError } = await client.auth.getClaims();
  const amr: unknown = data?.claims.amr;
  const recovered =
    !claimsError &&
    Array.isArray(amr) &&
    amr.some(
      (entry: { method?: unknown; timestamp?: unknown }) =>
        entry?.method === "recovery" &&
        typeof entry.timestamp === "number" &&
        nowMs / 1000 - entry.timestamp <= RECOVERY_WINDOW_SECONDS,
    );
  if (!recovered) {
    throw new AppError("AUTHORIZATION_ERROR", "Open a new password reset link to change the password");
  }

  const { error } = await client.auth.updateUser({ password });
  if (error) {
    if (isOutage(error)) throw unavailable();
    if (error.code === "same_password") {
      throw new AppError("VALIDATION_ERROR", "New password must differ from the old one");
    }
    throw new AppError("VALIDATION_ERROR", "Password could not be updated");
  }
  // Best effort: end every other session of this account.
  await client.auth.signOut({ scope: "others" });
}

export async function startGoogleSignIn(client: Client, appUrl: string, next: unknown): Promise<string> {
  const path = safeRedirectPath(next);
  const { data, error } = await client.auth.signInWithOAuth({
    provider: "google",
    options: {
      redirectTo: `${appUrl}/api/auth/callback?next=${encodeURIComponent(path)}`,
      skipBrowserRedirect: true,
    },
  });
  if (error || !data.url) throw unavailable();
  return data.url;
}

/** Returns the URL to send the browser to. It is always on the application's own origin. */
export async function handleCallback(client: Client, params: URLSearchParams, appUrl: string): Promise<string> {
  const failed = (reason: string) => `${appUrl}/?auth_error=${reason}`;
  const providerError = params.get("error");
  if (providerError) return failed(providerError === "access_denied" ? "access_denied" : "oauth_failed");

  const code = params.get("code");
  if (!code || code.length > 2048) return failed("invalid_callback");
  const { error } = await client.auth.exchangeCodeForSession(code);
  if (error) return failed("exchange_failed");

  return new URL(safeRedirectPath(params.get("next")), appUrl).toString();
}

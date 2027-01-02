import { AppError, type ErrorCode } from "./app-error.ts";

export type DbError = { code?: string; message?: string; details?: string | null };
export type DbErrorOverrides = Record<string, [ErrorCode, string]>;

const DEFAULTS: DbErrorOverrides = {
  "42501": ["AUTHORIZATION_ERROR", "You do not have access to this resource"],
  "22023": ["VALIDATION_ERROR", "Invalid request"],
  "22P02": ["VALIDATION_ERROR", "Invalid request"],
  "23505": ["CONFLICT", "The resource already exists"],
  "23503": ["CONFLICT", "The operation conflicts with the current state"],
  "23514": ["CONFLICT", "The operation conflicts with the current state"],
  "40001": ["CONFLICT", "Concurrent change, please retry"],
  "40P01": ["CONFLICT", "Concurrent change, please retry"],
};

const QUOTA_NAMES: Record<string, string> = {
  personal_devices: "personal devices",
  family_devices: "family devices",
  family_members: "family members",
  personal_rules: "personal blocking rules",
  family_rules: "family blocking rules",
};

/** Maps a PostgREST/Postgres error to a safe AppError. Database text is never forwarded. */
export function dbError(error: DbError, overrides: DbErrorOverrides = {}): AppError {
  const code = error.code ?? "";
  const known = overrides[code] ?? DEFAULTS[code];
  if (known) return new AppError(...known);
  // FL001 is the quota SQLSTATE raised by migration 0026.
  if (code === "FL001") {
    if (error.message?.includes("Family plan")) {
      return new AppError("CONFLICT", "An active Family plan is required");
    }
    const name = QUOTA_NAMES[error.details ?? ""];
    return new AppError("CONFLICT", name ? `Plan limit reached for ${name}` : "Plan limit reached");
  }
  console.error("Database error:", code || "unknown");
  return new AppError("INTERNAL_ERROR", "Something went wrong");
}

export function unwrap<T>(result: { data: T; error: DbError | null }, overrides?: DbErrorOverrides): T {
  if (result.error) throw dbError(result.error, overrides);
  return result.data;
}

import { z } from "zod";

/** True for Supabase keys that must never be public. */
function isPrivilegedKey(key: string): boolean {
  if (key.startsWith("sb_secret_")) return true;
  const payload = key.split(".")[1];
  if (!payload) return false;
  try {
    const json = JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/")));
    return json.role === "service_role";
  } catch {
    return false;
  }
}

const publicEnvSchema = z.object({
  NEXT_PUBLIC_SUPABASE_URL: z.url({ protocol: /^https?$/ }),
  NEXT_PUBLIC_SUPABASE_ANON_KEY: z
    .string()
    .min(1)
    .refine((key) => !isPrivilegedKey(key), "must not be a service-role/secret key"),
});

const appUrlSchema = z.object({ APP_URL: z.url({ protocol: /^https?$/ }) });

const serviceEnvSchema = z.object({
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1).refine(isPrivilegedKey, "must be a service-role/secret key"),
});

const cronEnvSchema = z.object({ CRON_SECRET: z.string().min(32) });

export type PublicEnv = z.infer<typeof publicEnvSchema>;

export class EnvError extends Error {
  override name = "EnvError";
}

/** Error messages name the variables, never their values. */
function validate<T extends z.ZodType>(schema: T, source: Record<string, string | undefined>): z.infer<T> {
  const result = schema.safeParse(source);
  if (!result.success) {
    const names = [...new Set(result.error.issues.map((issue) => issue.path.join(".")))];
    throw new EnvError(`Missing or invalid environment variables: ${names.join(", ")}`);
  }
  return result.data;
}

/** Pure validator. */
export function parsePublicEnv(source: Record<string, string | undefined>): PublicEnv {
  return validate(publicEnvSchema, source);
}

/** Origin of this application, used to build auth redirect URLs. Never taken from request headers. */
export function parseAppUrl(source: Record<string, string | undefined>): string {
  return new URL(validate(appUrlSchema, source).APP_URL).origin;
}

export function parseServiceRoleKey(source: Record<string, string | undefined>): string {
  return validate(serviceEnvSchema, source).SUPABASE_SERVICE_ROLE_KEY;
}

/** Read lazily so that a build does not require configuration. */
export function getPublicEnv(): PublicEnv {
  // Literal references are required for Next.js to inline NEXT_PUBLIC_ values.
  return parsePublicEnv({
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  });
}

export function getAppUrl(): string {
  return parseAppUrl({ APP_URL: process.env.APP_URL });
}

/** Server only: Next.js never inlines this into client bundles (no NEXT_PUBLIC_ prefix). */
export function getServiceRoleKey(): string {
  return parseServiceRoleKey({ SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY });
}

export function parseCronSecret(source: Record<string, string | undefined>): string {
  return validate(cronEnvSchema, source).CRON_SECRET;
}

/** Server only: authenticates invocations of the policy worker. */
export function getCronSecret(): string {
  return parseCronSecret({ CRON_SECRET: process.env.CRON_SECRET });
}

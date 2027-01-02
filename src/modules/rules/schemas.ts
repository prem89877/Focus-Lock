import { z } from "zod";

import { pageShape } from "../../lib/api/pagination.ts";
import { uuid } from "../../lib/validation/parse.ts";

const ruleName = z.string().trim().min(1).max(100);

// Targets, schedules and assignments have their own endpoints: the database has no function
// that creates a rule and its children in one transaction.
export const createRuleSchema = z.strictObject({ name: ruleName, familyId: uuid.optional() });

export const updateRuleSchema = z
  .strictObject({ name: ruleName.optional(), enabled: z.boolean().optional() })
  .refine((data) => data.name !== undefined || data.enabled !== undefined, "Nothing to update");

export const listRulesSchema = z
  .strictObject({
    ...pageShape,
    scope: z.enum(["personal", "family"]).optional(),
    familyId: uuid.optional(),
    enabled: z.enum(["true", "false"]).optional(),
  })
  .refine((q) => !(q.scope === "personal" && q.familyId), {
    path: ["familyId"],
    message: "Not allowed with personal scope",
  });

/** Same pattern as private.is_valid_domain (migration 0009). */
const DOMAIN = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;

/**
 * Exact host name. Only case, surrounding space and one trailing dot are normalized.
 * URLs, ports, paths, wildcards, IP addresses and non-punycode names are rejected.
 */
export const domain = z
  .string()
  .max(300)
  .transform((value) => value.trim().toLowerCase().replace(/\.$/, ""))
  .pipe(z.string().max(253).regex(DOMAIN, "Enter a host name such as example.com, without scheme or path"));

/** Same rules as private.is_valid_app_identifier. iOS and browsers have no app identifiers. */
const APP_PATTERNS = {
  android: /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/,
  macos: /^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/,
  windows: /^([^\\/:*?"<>|]+\.exe|[a-z0-9.-]+_[a-z0-9]{13}![a-z0-9._-]+)$/,
} as const;

export const createTargetSchema = z
  .discriminatedUnion("type", [
    z.strictObject({ type: z.literal("domain"), domain }),
    z.strictObject({ type: z.literal("category"), categoryId: uuid }),
    z.strictObject({
      type: z.literal("app"),
      platform: z.enum(["android", "macos", "windows"]),
      appIdentifier: z.string().trim().min(1).max(255),
    }),
    z.strictObject({ type: z.literal("ios_selection"), selectionRef: uuid, deviceId: uuid }),
  ])
  .superRefine((target, ctx) => {
    if (target.type !== "app") return;
    const value = target.platform === "windows" ? target.appIdentifier.toLowerCase() : target.appIdentifier;
    if (!APP_PATTERNS[target.platform].test(value)) {
      ctx.addIssue({
        code: "custom",
        path: ["appIdentifier"],
        message: `Invalid ${target.platform} app identifier`,
      });
    }
  });

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

function isTimezone(value: string): boolean {
  if (value !== "UTC" && !value.includes("/")) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** Local wall-clock window. end < start means overnight; days are ISO (1 = Monday, start day). */
export const scheduleSchema = z
  .strictObject({
    days: z.array(z.number().int().min(1).max(7)).min(1).max(7),
    startTime: z.string().regex(TIME, "Use HH:MM"),
    endTime: z.string().refine((value) => value === "24:00" || TIME.test(value), "Use HH:MM or 24:00"),
    timezone: z.string().min(1).max(64).refine(isTimezone, "Use UTC or an IANA zone such as Asia/Kolkata"),
  })
  .refine((s) => s.startTime !== s.endTime, { path: ["endTime"], message: "Must differ from startTime" });

export const assignDeviceSchema = z.strictObject({ deviceId: uuid });

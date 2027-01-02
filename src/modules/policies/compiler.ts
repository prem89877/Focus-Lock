import { z } from "zod";

import { uuid } from "../../lib/validation/parse.ts";

export const COMPILER_VERSION = "focuslock-ts-1";

const scheduleSchema = z.object({
  days_of_week: z.array(z.number().int().min(1).max(7)),
  start_time: z.string(),
  end_time: z.string(),
  timezone: z.string(),
  overnight: z.boolean(),
});

/** Shape returned by get_policy_build_input (0021). Unknown keys are dropped. */
const buildInputSchema = z.object({
  schema_version: z.literal(1),
  device_id: uuid,
  platform: z.string(),
  scope: z.object({ type: z.enum(["user", "family"]), id: uuid }),
  rules: z.array(
    z.object({
      rule_id: uuid,
      revision: z.number().int(),
      domains: z.array(z.string()),
      apps: z.array(z.string()),
      ios_selections: z.array(z.string()),
      schedules: z.array(scheduleSchema),
    }),
  ),
  unlocks: z.array(z.object({ rule_id: uuid, request_id: uuid, expires_at: z.string() })).default([]),
  expires_at: z.string().nullable(),
});

export type PolicyDocument = z.infer<typeof buildInputSchema>;

// Code-point order: independent of the server's locale.
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const unique = (values: string[]) => [...new Set(values)].sort(compare);
const scheduleKey = (s: z.infer<typeof scheduleSchema>) =>
  [s.timezone, s.start_time, s.end_time, s.days_of_week.join("")].join("|");

/**
 * Pure and deterministic: the same database state gives the same document, so the database
 * can skip unchanged versions by checksum. No timestamps or version numbers are added here.
 * All rules block, so overlapping rules and schedules combine as a union; there is no priority.
 */
export function compilePolicy(input: unknown): PolicyDocument {
  const source = buildInputSchema.parse(input);
  return {
    ...source,
    rules: source.rules
      .map((rule) => ({
        ...rule,
        domains: unique(rule.domains),
        apps: unique(rule.apps),
        ios_selections: unique(rule.ios_selections),
        schedules: rule.schedules
          .map((s) => ({ ...s, days_of_week: [...new Set(s.days_of_week)].sort((a, b) => a - b) }))
          .sort((a, b) => compare(scheduleKey(a), scheduleKey(b))),
      }))
      .sort((a, b) => compare(a.rule_id, b.rule_id)),
    unlocks: [...source.unlocks].sort(
      (a, b) => compare(a.rule_id, b.rule_id) || compare(a.request_id, b.request_id),
    ),
  };
}

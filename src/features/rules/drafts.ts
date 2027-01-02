// Client-side checks reuse the backend's own schemas, so the two can never disagree.
import { createTargetSchema, scheduleSchema } from "../../modules/rules/schemas.ts";
import type { ScheduleInput } from "../../services/focus.ts";

export type TargetInput =
  | { type: "domain"; domain: string }
  | { type: "category"; categoryId: string }
  | { type: "app"; platform: "android" | "macos" | "windows"; appIdentifier: string };

type TargetLike = {
  type: string;
  domain?: string | null;
  categoryId?: string | null;
  platform?: string | null;
  appIdentifier?: string | null;
};

export function targetKey(t: TargetLike): string {
  if (t.type === "domain") return `domain:${t.domain}`;
  if (t.type === "category") return `category:${t.categoryId}`;
  const app = t.appIdentifier ?? "";
  return `app:${t.platform}:${t.platform === "windows" ? app.toLowerCase() : app}`;
}

type Result<T> = { ok: true; value: T } | { ok: false; message: string };

export function parseTarget(draft: unknown, existing: TargetLike[]): Result<TargetInput> {
  const parsed = createTargetSchema.safeParse(draft);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "Invalid target" };
  const value = parsed.data;
  if (value.type === "ios_selection") return { ok: false, message: "iOS selections are made on the device" };
  if (existing.some((t) => targetKey(t) === targetKey(value))) return { ok: false, message: "This target is already added" };
  return { ok: true, value };
}

export function parseSchedule(draft: ScheduleInput): Result<ScheduleInput> {
  const parsed = scheduleSchema.safeParse(draft);
  if (parsed.success) return { ok: true, value: parsed.data };
  const issue = parsed.error.issues[0];
  return { ok: false, message: issue?.path[0] === "days" ? "Choose at least one day" : (issue?.message ?? "Invalid schedule") };
}

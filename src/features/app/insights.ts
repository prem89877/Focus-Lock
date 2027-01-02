// Pure presentation logic for activity and analytics. Dates are UTC days, as the backend counts them.
import type { Activity } from "../../services/focus.ts";
import type { Counts, DayStats } from "../../services/insights.ts";
import { activityLabel, type Tone } from "./status.ts";

const DAY_MS = 86_400_000;
/** The server removes activity and daily statistics older than this. */
export const HISTORY_DAYS = 90;

const toDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
export const today = (now = Date.now()) => toDay(now);
export const earliestDay = (now = Date.now()) => toDay(now - HISTORY_DAYS * DAY_MS);

export type Preset = "today" | "7" | "30" | "90" | "custom" | "all";
export type Range = { preset: Preset; from: string; to: string };

export const PRESETS: [Preset, string][] = [
  ["today", "Today"],
  ["7", "Last 7 days"],
  ["30", "Last 30 days"],
  ["90", "Last 90 days"],
  ["custom", "Custom range"],
];

export function presetRange(preset: Preset, now = Date.now()): Range {
  if (preset === "all") return { preset, from: "", to: "" };
  const days = preset === "today" ? 1 : preset === "custom" ? 7 : Number(preset);
  return { preset, from: toDay(now - (days - 1) * DAY_MS), to: toDay(now) };
}

export function rangeError(range: Pick<Range, "from" | "to">, now = Date.now()): string | null {
  if (!range.from || !range.to) return "Choose both a start and an end date.";
  if (range.from > range.to) return "The start date must not be after the end date.";
  if (range.to > today(now)) return "The end date cannot be in the future.";
  if (range.from < earliestDay(now)) return `History is kept for ${HISTORY_DAYS} days. Choose a later start date.`;
  return null;
}

/** Personal rows have no family, so a family filter is never sent with the personal scope. */
export function scopeParams(scope: string, familyId: string) {
  return { scope: scope || undefined, familyId: scope === "personal" ? undefined : familyId || undefined };
}

export const CATEGORY_LABELS: Record<string, string> = {
  block_attempt: "Blocked attempts",
  enforcement: "Device enforcement",
  rule_change: "Rule changes",
  unlock: "Unlocks",
  device_registration: "Devices",
  device_sync: "Policy and sync",
  security: "Security and partners",
};
export const categoryLabel = (category: string) => CATEGORY_LABELS[category] ?? "Other";

const EXTRA: Record<string, string> = {
  "unlock.requested": "Unlock requested",
  "unlock.approved": "Unlock approved",
  "unlock.emergency_approved": "Emergency unlock approved",
  "rule.device_assigned": "Rule assigned to a device",
  "rule.device_unassigned": "Rule removed from a device",
  "device.credential_issued": "Device credential issued",
  "device.credential_rotated": "Device credential replaced",
  "device.credentials_revoked": "Device credentials revoked",
  "device.sync_reset": "Device sync reset",
  "accountability.invited": "Accountability partner invited",
  "accountability.accepted": "Accountability partner accepted",
  "accountability.revoked": "Accountability partnership ended",
};
export const describeActivity = (entry: Activity) =>
  entry.category === "enforcement" || entry.category === "block_attempt"
    ? activityLabel(entry)
    : (EXTRA[entry.event] ?? activityLabel(entry));

const OUTCOMES: Record<string, { label: string; tone: Tone }> = {
  "sync.applied": { label: "Applied", tone: "ok" },
  "sync.failed": { label: "Failed", tone: "bad" },
  "policy.job_failed": { label: "Failed", tone: "bad" },
  "policy.published": { label: "Generated, not yet confirmed", tone: "warn" },
  "unlock.requested": { label: "Requested", tone: "warn" },
  "unlock.approved": { label: "Approved", tone: "ok" },
  "unlock.emergency_approved": { label: "Approved", tone: "ok" },
};

/** The backend has no status field. Only outcomes that the event code itself states are shown. */
export function activityOutcome(entry: Pick<Activity, "category" | "event">): { label: string; tone: Tone } | null {
  if (entry.category === "block_attempt") return { label: "Attempt reported", tone: "idle" };
  if (entry.category === "enforcement") return { label: "Reported by device", tone: "idle" };
  return OUTCOMES[entry.event] ?? null;
}

export type Grouping = "day" | "week" | "month";

/** Presentation-only sums of the backend's daily rows. Weeks start on Monday. */
export function groupDays(days: DayStats[], grouping: Grouping): (Counts & { date: string; days: number })[] {
  const buckets = new Map<string, Counts & { date: string; days: number }>();
  for (const day of days) {
    const ms = Date.parse(`${day.date}T00:00:00Z`);
    const key =
      grouping === "day"
        ? day.date
        : grouping === "month"
          ? day.date.slice(0, 7)
          : toDay(ms - ((new Date(ms).getUTCDay() + 6) % 7) * DAY_MS);
    const bucket = buckets.get(key) ?? {
      date: key,
      days: 0,
      blockedAttempts: 0,
      enforcementEvents: 0,
      approvedUnlocks: 0,
      emergencyUnlocks: 0,
    };
    bucket.days += 1;
    bucket.blockedAttempts += day.blockedAttempts;
    bucket.enforcementEvents += day.enforcementEvents;
    bucket.approvedUnlocks += day.approvedUnlocks;
    bucket.emergencyUnlocks += day.emergencyUnlocks;
    buckets.set(key, bucket);
  }
  return [...buckets.values()];
}

export function periodLabel(date: string, grouping: Grouping): string {
  const value = new Date(`${date.length === 7 ? `${date}-01` : date}T00:00:00Z`);
  const text = value.toLocaleDateString(undefined, {
    timeZone: "UTC",
    ...(grouping === "month" ? { month: "short", year: "numeric" } : { month: "short", day: "numeric" }),
  });
  return grouping === "week" ? `Week of ${text}` : text;
}

export const hasEvents = (totals: Counts) => Object.values(totals).some((value) => value > 0);

/** "…" while loading and "Unavailable" after a failure, so neither looks like a real zero. */
export function metric(value: number | string | undefined, failed: unknown): string | number {
  return value ?? (failed ? "Unavailable" : "…");
}

/** The sync report lists only the caller's own devices, so it is used to drop everyone else's. */
export function ownDevices<T extends { id: string }>(devices: T[], own: { deviceId: string }[]): T[] {
  const ids = new Set(own.map((entry) => entry.deviceId));
  return devices.filter((device) => ids.has(device.id));
}

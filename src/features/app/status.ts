// Pure presentation logic. It reports what the backend recorded and never assumes enforcement.
import type { Activity, Device, DeviceSync, Quota, RuleBundle, Schedule, Target } from "../../services/focus.ts";

export const PLATFORMS: Record<string, { label: string; type: string }> = {
  android: { label: "Android", type: "Mobile" },
  ios: { label: "iOS", type: "Mobile" },
  windows: { label: "Windows", type: "Desktop" },
  macos: { label: "macOS", type: "Desktop" },
  chrome: { label: "Chrome", type: "Browser extension" },
  edge: { label: "Edge", type: "Browser extension" },
  firefox: { label: "Firefox", type: "Browser extension" },
};
export const platformLabel = (code: string | null) => (code ? (PLATFORMS[code]?.label ?? code) : "Unknown platform");
export const platformType = (code: string | null) => (code ? (PLATFORMS[code]?.type ?? "Unknown") : "Unknown");

export type Tone = "ok" | "warn" | "bad" | "idle";
export type Health = { key: string; label: string; tone: Tone; detail: string };

export function deviceHealth(device: Pick<Device, "status">, sync: DeviceSync | undefined): Health {
  if (device.status === "revoked") {
    return { key: "revoked", label: "Revoked", tone: "idle", detail: "Access is revoked. Removal of local blocking is not confirmed." };
  }
  if (!sync) {
    return { key: "unknown", label: "Enforcement unknown", tone: "idle", detail: "Sync state is only available for your own devices." };
  }
  if (sync.syncStatus === "failed") {
    return { key: "failed", label: "Enforcement failed", tone: "bad", detail: `The device reported a failure${sync.errorCode ? ` (${sync.errorCode})` : ""}.` };
  }
  if (sync.syncStatus === "stale") {
    return { key: "stale", label: "Sync overdue", tone: "bad", detail: "The latest policy was not confirmed in time. The device may be offline." };
  }
  if (sync.targetVersion === 0) {
    return { key: "no_policy", label: "Policy generation pending", tone: "warn", detail: "No policy has been generated for this device yet." };
  }
  if (sync.syncStatus === "applied" && sync.appliedVersion === sync.targetVersion) {
    return { key: "applied", label: "Policy applied", tone: "ok", detail: `The device reported version ${sync.appliedVersion} as applied.` };
  }
  return { key: "pending", label: "Policy pending", tone: "warn", detail: `Version ${sync.targetVersion} is generated but the device has not reported it applied.` };
}

export type Step = { label: string; done: boolean; note: string };

/** How far the latest policy got. Delivery is not version-stamped, so it is only claimed when certain. */
export function policySteps(sync: DeviceSync | undefined): Step[] {
  const generated = !!sync && sync.targetVersion > 0;
  const applied = generated && sync.syncStatus === "applied" && sync.appliedVersion === sync.targetVersion;
  return [
    { label: "Generated", done: generated, note: generated ? `Version ${sync.targetVersion}` : "Not yet" },
    { label: "Delivered", done: applied, note: applied ? "Confirmed by the device report" : sync?.lastDeliveredAt ? "Latest version not confirmed" : "Not delivered" },
    { label: "Acknowledged", done: applied, note: applied ? "Device answered" : "No answer for the latest version" },
    { label: "Applied", done: applied, note: applied ? `Version ${sync.appliedVersion}` : "Not confirmed" },
  ];
}

/** True when a rule changed after the device last reported success. */
export function changedSinceApplied(ruleUpdatedAt: string, sync: DeviceSync | undefined): boolean {
  return !sync?.lastAppliedAt || Date.parse(ruleUpdatedAt) > Date.parse(sync.lastAppliedAt);
}

export function formatTime(value: string | null | undefined, empty = "Never"): string {
  if (!value) return empty;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? empty : date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

const DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
export const dayName = (day: number) => DAY_NAMES[day - 1] ?? String(day);

export function formatSchedule(s: Omit<Schedule, "id">): string {
  const days = s.days.length === 7 ? "Every day" : [...s.days].sort((a, b) => a - b).map(dayName).join(", ");
  return `${days}, ${s.startTime} to ${s.endTime}${s.overnight ? " next day" : ""} (${s.timezone})`;
}

/** A rule with no schedule row applies at all times (migration 0011). */
export const scheduleSummary = (schedules: Schedule[]) =>
  schedules.length === 0
    ? "Always on"
    : schedules.length === 1
      ? formatSchedule(schedules[0]!)
      : `${schedules.length} time windows`;

export function targetLabel(target: Target, categories: Map<string, string>): string {
  if (target.type === "domain") return target.domain ?? "Website";
  if (target.type === "category") return `Category: ${categories.get(target.categoryId ?? "") ?? "unavailable"}`;
  if (target.type === "app") return `${target.appIdentifier} (${platformLabel(target.platform)})`;
  return "iOS app selection";
}

const RESOURCES: Record<string, string> = {
  personal_devices: "Personal devices",
  personal_rules: "Personal rules",
  family_members: "Family members",
  family_devices: "Family devices",
  family_rules: "Family rules",
};

/** Restates the backend's quota row; nothing is recalculated except the remainder for display. */
export function quotaView(q: Quota) {
  const unlimited = q.limit === null;
  const inactive = !unlimited && q.limit === 0 && !q.canAdd;
  return {
    label: RESOURCES[q.resource] ?? q.resource,
    usage: unlimited ? `${q.used} used, unlimited` : `${q.used} of ${q.limit} used`,
    remaining: inactive
      ? "No active plan for adding"
      : unlimited
        ? "No limit"
        : `${Math.max(0, (q.limit ?? 0) - q.used)} remaining`,
    over: q.overQuota,
  };
}

export type DeviceFilter = { search: string; platform: string; status: string; scope: string; sort: string };

export function filterDevices(devices: Device[], filter: DeviceFilter, health: (d: Device) => Health): Device[] {
  const search = filter.search.trim().toLowerCase();
  return devices
    .filter(
      (d) =>
        (!search || d.name.toLowerCase().includes(search)) &&
        (!filter.platform || d.platform === filter.platform) &&
        (!filter.scope || d.scope === filter.scope) &&
        (!filter.status || d.status === filter.status || health(d).key === filter.status),
    )
    .sort((a, b) => {
      if (filter.sort === "name") return a.name.localeCompare(b.name);
      if (filter.sort === "seen") return (b.lastSeenAt ?? "").localeCompare(a.lastSeenAt ?? "");
      if (filter.sort === "oldest") return a.createdAt.localeCompare(b.createdAt);
      return b.createdAt.localeCompare(a.createdAt);
    });
}

export type RuleFilter = { search: string; status: string; scope: string; type: string; sort: string };
type RuleLike = RuleBundle["rule"];

/** `targetTypes` is only needed (and loaded) when filtering by type. */
export function filterRules(rules: RuleLike[], filter: RuleFilter, targetTypes?: Map<string, Set<string>>): RuleLike[] {
  const search = filter.search.trim().toLowerCase();
  return rules
    .filter(
      (r) =>
        (!search || r.name.toLowerCase().includes(search)) &&
        (!filter.status || (filter.status === "active") === r.enabled) &&
        (!filter.scope || r.scope === filter.scope) &&
        (!filter.type || !targetTypes || (targetTypes.get(r.id)?.has(filter.type) ?? false)),
    )
    .sort((a, b) => {
      if (filter.sort === "name") return a.name.localeCompare(b.name);
      if (filter.sort === "modified") return b.updatedAt.localeCompare(a.updatedAt);
      if (filter.sort === "oldest") return a.createdAt.localeCompare(b.createdAt);
      return b.createdAt.localeCompare(a.createdAt);
    });
}

export function paginate<T>(items: T[], page: number, size = 10) {
  const pages = Math.max(1, Math.ceil(items.length / size));
  const current = Math.min(Math.max(1, page), pages);
  return { items: items.slice((current - 1) * size, current * size), page: current, pages, total: items.length };
}

/** Same scope rule as the database: personal with personal, family with its own family. */
export function eligibleDevices(
  rule: { scope: string; familyId: string | null },
  devices: Device[],
  userId: string,
): Device[] {
  return devices.filter(
    (d) =>
      d.status === "active" &&
      (rule.scope === "family" ? d.familyId === rule.familyId : d.familyId === null && d.userId === userId),
  );
}

export const canManage = (
  rule: { scope: string; familyId: string | null },
  families: { id: string; role: string }[],
) => rule.scope === "personal" || families.some((f) => f.id === rule.familyId && f.role !== "member");

const EVENTS: Record<string, string> = {
  "device.registered": "Device registered",
  "device.revoked": "Device revoked",
  "device.renamed": "Device renamed",
  "rule.created": "Rule created",
  "rule.updated": "Rule updated",
  "rule.deleted": "Rule deleted",
  "policy.published": "Policy generated",
  "policy.job_failed": "Policy generation failed",
  "sync.applied": "Policy applied by device",
  "sync.failed": "Policy failed on device",
};

export function activityLabel(activity: Pick<Activity, "category" | "event" | "domain">): string {
  if (activity.category === "block_attempt") return `Blocked attempt${activity.domain ? `: ${activity.domain}` : ""}`;
  if (activity.category === "enforcement") return `Enforcement event: ${activity.event.replace(/[._]/g, " ")}`;
  const text = EVENTS[activity.event] ?? activity.event.replace(/[._]/g, " ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

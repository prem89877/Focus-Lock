// Typed calls to the existing backend routes. No endpoint here is invented.
import { apiRequest } from "./api-client.ts";

export type Scope = "personal" | "family";
export type Paged<T> = { items: T[]; limit: number; offset: number; hasMore: boolean };

export type Device = {
  id: string;
  userId: string;
  platform: string | null;
  scope: Scope;
  familyId: string | null;
  familyRequestedId: string | null;
  name: string;
  appVersion: string | null;
  status: string;
  lastSeenAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  updatedAt: string;
};
export type Rule = {
  id: string;
  scope: Scope;
  familyId: string | null;
  name: string;
  enabled: boolean;
  revision: number;
  createdAt: string;
  updatedAt: string;
};
export type Target = {
  id: string;
  type: string;
  categoryId: string | null;
  domain: string | null;
  platform: string | null;
  appIdentifier: string | null;
  selectionRef: string | null;
  deviceId: string | null;
};
export type Schedule = {
  id: string;
  days: number[];
  startTime: string;
  endTime: string;
  timezone: string;
  overnight: boolean;
};
export type ScheduleInput = { days: number[]; startTime: string; endTime: string; timezone: string };
export type Assignment = { deviceId: string; assignedAt: string };
export type Category = { id: string; code: string; name: string; description: string | null };
export type CategoryEntry = {
  id: string;
  type: string;
  domain: string | null;
  platform: string | null;
  appIdentifier: string | null;
};
export type Quota = {
  resource: string;
  plan: string | null;
  used: number;
  limit: number | null;
  overQuota: boolean;
  canAdd: boolean;
};
export type Family = { id: string; name: string; status: string; role: "owner" | "admin" | "member"; createdAt: string };
export type DeviceSync = {
  deviceId: string;
  name: string;
  status: string;
  lastSeenAt: string | null;
  syncStatus: string;
  targetVersion: number;
  appliedVersion: number;
  errorCode: string | null;
  lastDeliveredAt: string | null;
  lastAppliedAt: string | null;
  lastFailureAt: string | null;
};
export type Activity = {
  id: string;
  category: string;
  event: string;
  deviceId: string | null;
  ruleId: string | null;
  familyId: string | null;
  domain: string | null;
  occurredAt: string;
};
export type Summary = {
  from: string;
  to: string;
  totals: { blockedAttempts: number; enforcementEvents: number; approvedUnlocks: number; emergencyUnlocks: number };
};

const get = async <T>(path: string) => (await apiRequest<T>(path)).data;
const send = <T = null>(method: "POST" | "PATCH" | "DELETE", path: string, body?: unknown) =>
  apiRequest<T>(path, { method, body });
const id = encodeURIComponent;

const PAGE = 100;
const MAX_PAGES = 20;

/** The backend has no search or sort parameters, so list screens load every page first. */
export async function fetchAll<T>(path: string): Promise<{ items: T[]; truncated: boolean }> {
  const items: T[] = [];
  const join = path.includes("?") ? "&" : "?";
  for (let page = 0; page < MAX_PAGES; page++) {
    const data = await get<Paged<T>>(`${path}${join}limit=${PAGE}&offset=${page * PAGE}`);
    items.push(...data.items);
    if (!data.hasMore) return { items, truncated: false };
  }
  return { items, truncated: true };
}

// Devices
export const listDevices = () => fetchAll<Device>("/api/devices");
export const listFamilyDevices = (familyId: string) => fetchAll<Device>(`/api/devices?familyId=${id(familyId)}`);
export const getDevice = (deviceId: string) => get<Device>(`/api/devices/${id(deviceId)}`);
export const registerDevice = (body: { platform: string; name: string; appVersion?: string }) =>
  send<{ deviceId: string }>("POST", "/api/devices", body);
export const renameDevice = (deviceId: string, name: string) =>
  send<Device>("PATCH", `/api/devices/${id(deviceId)}`, { name });
export const revokeDevice = (deviceId: string) => send("DELETE", `/api/devices/${id(deviceId)}`);

// Quota, families, sync, activity, statistics
export const getQuota = (familyId?: string) => get<Quota[]>(`/api/quota${familyId ? `?familyId=${id(familyId)}` : ""}`);
export const listFamilies = () => get<Family[]>("/api/families");
/** Only covers the caller's own devices. */
export async function listDeviceSync(): Promise<DeviceSync[]> {
  const items: DeviceSync[] = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const data = await get<{ devices: Paged<DeviceSync> }>(`/api/analytics/sync?limit=${PAGE}&offset=${page * PAGE}`);
    items.push(...data.devices.items);
    if (!data.devices.hasMore) break;
  }
  return items;
}
export const getSummary = () => get<Summary>("/api/analytics/summary");
export const listActivity = (limit: number, deviceId?: string) =>
  get<Paged<Activity>>(`/api/activity?limit=${limit}${deviceId ? `&deviceId=${id(deviceId)}` : ""}`);
export const listPendingUnlocks = () => get<Paged<unknown>>("/api/unlock-requests?status=pending&limit=100");

// Categories
export const listCategories = () => fetchAll<Category>("/api/blocking-categories");
export const getCategory = (categoryId: string) => get<Category>(`/api/blocking-categories/${id(categoryId)}`);
export const listCategoryEntries = (categoryId: string, offset: number, limit = 25) =>
  get<Paged<CategoryEntry>>(`/api/blocking-categories/${id(categoryId)}/entries?limit=${limit}&offset=${offset}`);

// Rules
const rulePath = (ruleId: string) => `/api/blocking-rules/${id(ruleId)}`;
export const listRules = () => fetchAll<Rule>("/api/blocking-rules");
export const getRule = (ruleId: string) => get<Rule>(rulePath(ruleId));
export const createRule = (body: { name: string; familyId?: string }) =>
  send<{ ruleId: string }>("POST", "/api/blocking-rules", body);
export const updateRule = (ruleId: string, body: { name?: string; enabled?: boolean }) =>
  send<Rule>("PATCH", rulePath(ruleId), body);
export const deleteRule = (ruleId: string) => send("DELETE", rulePath(ruleId));

export const listTargets = async (ruleId: string) => (await fetchAll<Target>(`${rulePath(ruleId)}/targets`)).items;
export const addTarget = (ruleId: string, body: unknown) =>
  send<{ targetId: string }>("POST", `${rulePath(ruleId)}/targets`, body);
export const removeTarget = (ruleId: string, targetId: string) =>
  send("DELETE", `${rulePath(ruleId)}/targets/${id(targetId)}`);

export const listSchedules = async (ruleId: string) => (await fetchAll<Schedule>(`${rulePath(ruleId)}/schedules`)).items;
export const addSchedule = (ruleId: string, body: ScheduleInput) =>
  send<{ scheduleId: string }>("POST", `${rulePath(ruleId)}/schedules`, body);
export const updateSchedule = (ruleId: string, scheduleId: string, body: ScheduleInput) =>
  send("PATCH", `${rulePath(ruleId)}/schedules/${id(scheduleId)}`, body);
export const removeSchedule = (ruleId: string, scheduleId: string) =>
  send("DELETE", `${rulePath(ruleId)}/schedules/${id(scheduleId)}`);

export const listAssignments = async (ruleId: string) =>
  (await fetchAll<Assignment>(`${rulePath(ruleId)}/devices`)).items;
export const assignDevice = (ruleId: string, deviceId: string) =>
  send("POST", `${rulePath(ruleId)}/devices`, { deviceId });
export const unassignDevice = (ruleId: string, deviceId: string) =>
  send("DELETE", `${rulePath(ruleId)}/devices/${id(deviceId)}`);

export type RuleBundle = { rule: Rule; targets: Target[]; schedules: Schedule[]; assignments: Assignment[] };

/** The list API returns rules without children, so they are fetched a few rules at a time. */
export async function loadRuleBundles(rules: Rule[], batch = 4): Promise<RuleBundle[]> {
  const bundles: RuleBundle[] = [];
  for (let start = 0; start < rules.length; start += batch) {
    bundles.push(
      ...(await Promise.all(
        rules.slice(start, start + batch).map(async (rule) => {
          const [targets, schedules, assignments] = await Promise.all([
            listTargets(rule.id),
            listSchedules(rule.id),
            listAssignments(rule.id),
          ]);
          return { rule, targets, schedules, assignments };
        }),
      )),
    );
  }
  return bundles;
}

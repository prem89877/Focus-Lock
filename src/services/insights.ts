// Typed calls to the existing activity and analytics routes. No endpoint or parameter is invented.
import { ApiError, apiRequest } from "./api-client.ts";
import type { Activity, DeviceSync, Paged } from "./focus.ts";

export type Counts = {
  blockedAttempts: number;
  enforcementEvents: number;
  approvedUnlocks: number;
  emergencyUnlocks: number;
};
export type DayStats = Counts & { date: string };
export type Stats = { from: string; to: string; totals: Counts; days: DayStats[] };
export type DeviceStats = { devices: (Counts & { deviceId: string; name: string | null })[] };
export type UnlockStats = {
  requested: number;
  approved: number;
  rejected: number;
  cancelled: number;
  emergencyRequested: number;
  emergencyApproved: number;
  cooldownApproved: number;
};
export type SyncReport = {
  events: { policiesPublished: number; appliedReports: number; failedReports: number; policyGenerationFailures: number };
  devices: Paged<DeviceSync>;
};
export type FamilyStats = { totals: Counts; members: (Counts & { userId: string; displayName: string | null })[] };

export type Params = Record<string, string | number | undefined>;

export function query(params: Params): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : "";
}

/** Fails visibly on a response without the expected field, so a screen never shows invented zeros. */
async function get<T>(path: string, field: keyof T & string): Promise<T> {
  const { data } = await apiRequest<T>(path);
  if (!data || typeof data !== "object" || (data as Record<string, unknown>)[field] === undefined) {
    throw new ApiError("BAD_RESPONSE", "The server sent an unexpected response.", 0);
  }
  return data;
}

export const listActivityPage = (params: Params) => get<Paged<Activity>>(`/api/activity${query(params)}`, "items");
export const getStats = (params: Params = {}) => get<Stats>(`/api/analytics/summary${query(params)}`, "days");
export const getDeviceStats = (params: Params) => get<DeviceStats>(`/api/analytics/devices${query(params)}`, "devices");
export const getUnlockStats = (params: Params) => get<UnlockStats>(`/api/analytics/unlocks${query(params)}`, "requested");
/** Accepts dates and a device only: the backend does not filter sync results by scope. */
export const getSyncReport = (params: Params) =>
  get<SyncReport>(`/api/analytics/sync${query({ ...params, limit: 100 })}`, "events");
/** Family owners and admins only; the server checks the role. */
export const getFamilyStats = (familyId: string, params: Params) =>
  get<FamilyStats>(`/api/families/${encodeURIComponent(familyId)}/analytics${query(params)}`, "members");

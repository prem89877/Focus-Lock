import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { breadcrumbs, isActive, NAV } from "../src/config/navigation.ts";
import {
  activityLabel,
  canManage,
  changedSinceApplied,
  deviceHealth,
  eligibleDevices,
  filterDevices,
  filterRules,
  formatSchedule,
  paginate,
  policySteps,
  quotaView,
  scheduleSummary,
  targetLabel,
} from "../src/features/app/status.ts";
import { parseSchedule, parseTarget } from "../src/features/rules/drafts.ts";
import { ApiError } from "../src/services/api-client.ts";
import {
  assignDevice,
  createRule,
  deleteRule,
  fetchAll,
  getQuota,
  getSummary,
  listDeviceSync,
  loadRuleBundles,
  registerDevice,
  renameDevice,
  revokeDevice,
  updateRule,
  type Device,
  type DeviceSync,
  type Rule,
} from "../src/services/focus.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

type Call = { url: string; method: string; body: unknown };

/** Mocks the backend envelope and records what the client sent. */
function mock(data: (url: string) => unknown) {
  const calls: Call[] = [];
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    calls.push({ url, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return Response.json({ success: true, data: data(url), message: "ok" });
  };
  return calls;
}

function failWith(code: string, message: string, status: number) {
  globalThis.fetch = async () => Response.json({ success: false, error: { code, message } }, { status });
}

const device = (over: Partial<Device> = {}): Device => ({
  id: "d1",
  userId: "u1",
  platform: "android",
  scope: "personal",
  familyId: null,
  familyRequestedId: null,
  name: "Phone",
  appVersion: null,
  status: "active",
  lastSeenAt: null,
  revokedAt: null,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  ...over,
});

const sync = (over: Partial<DeviceSync> = {}): DeviceSync => ({
  deviceId: "d1",
  name: "Phone",
  status: "active",
  lastSeenAt: null,
  syncStatus: "pending",
  targetVersion: 2,
  appliedVersion: 1,
  errorCode: null,
  lastDeliveredAt: null,
  lastAppliedAt: null,
  lastFailureAt: null,
  ...over,
});

const rule = (over: Partial<Rule> = {}): Rule => ({
  id: "r1",
  scope: "personal",
  familyId: null,
  name: "Evenings",
  enabled: true,
  revision: 1,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-02T00:00:00Z",
  ...over,
});

test("a device is applied only when it reported the current version", () => {
  const applied = deviceHealth(device(), sync({ syncStatus: "applied", appliedVersion: 2 }));
  assert.equal(applied.key, "applied");
  assert.equal(deviceHealth(device(), sync({ syncStatus: "applied" })).key, "pending");
  assert.equal(deviceHealth(device(), sync({ targetVersion: 0, appliedVersion: 0 })).key, "no_policy");
  assert.equal(deviceHealth(device(), sync({ syncStatus: "failed", errorCode: "E1" })).key, "failed");
  assert.equal(deviceHealth(device(), sync({ syncStatus: "stale" })).key, "stale");
  assert.equal(deviceHealth(device(), undefined).key, "unknown");
  assert.equal(deviceHealth(device({ status: "revoked" }), sync({ syncStatus: "applied", appliedVersion: 2 })).key, "revoked");
});

test("policy steps never claim delivery or acknowledgement of an unconfirmed version", () => {
  const pending = policySteps(sync({ lastDeliveredAt: "2026-01-01T00:00:00Z" }));
  assert.deepEqual(pending.map((s) => s.done), [true, false, false, false]);
  assert.deepEqual(policySteps(sync({ syncStatus: "applied", appliedVersion: 2 })).map((s) => s.done), [true, true, true, true]);
  assert.deepEqual(policySteps(undefined).map((s) => s.done), [false, false, false, false]);
  assert.equal(changedSinceApplied("2026-01-02T00:00:00Z", sync({ lastAppliedAt: "2026-01-01T00:00:00Z" })), true);
  assert.equal(changedSinceApplied("2026-01-01T00:00:00Z", sync({ lastAppliedAt: "2026-01-02T00:00:00Z" })), false);
});

test("quota view restates backend values", () => {
  const base = { resource: "personal_devices", plan: "free", used: 3, limit: 2, overQuota: true, canAdd: false };
  assert.deepEqual(quotaView(base), { label: "Personal devices", usage: "3 of 2 used", remaining: "0 remaining", over: true });
  assert.equal(quotaView({ ...base, limit: null, overQuota: false, canAdd: true }).usage, "3 used, unlimited");
  assert.equal(quotaView({ ...base, used: 0, limit: 0, overQuota: false }).remaining, "No active plan for adding");
});

test("device search, filters, sorting and pagination", () => {
  const items = [device(), device({ id: "d2", name: "Laptop", platform: "windows", createdAt: "2026-02-01T00:00:00Z" })];
  const start = { search: "", platform: "", status: "", scope: "", sort: "newest" };
  const health = (d: Device) => deviceHealth(d, undefined);
  assert.deepEqual(filterDevices(items, start, health).map((d) => d.id), ["d2", "d1"]);
  assert.deepEqual(filterDevices(items, { ...start, search: "pho" }, health).map((d) => d.id), ["d1"]);
  assert.deepEqual(filterDevices(items, { ...start, platform: "windows" }, health).map((d) => d.id), ["d2"]);
  assert.equal(filterDevices(items, { ...start, status: "unknown" }, health).length, 2);
  assert.equal(filterDevices(items, { ...start, scope: "family" }, health).length, 0);
  assert.deepEqual(paginate([1, 2, 3], 9, 2), { items: [3], page: 2, pages: 2, total: 3 });
});

test("rule filters by status, scope and target type", () => {
  const rules = [rule(), rule({ id: "r2", name: "Work", enabled: false, scope: "family", familyId: "f1" })];
  const start = { search: "", status: "", scope: "", type: "", sort: "name" };
  assert.deepEqual(filterRules(rules, { ...start, status: "inactive" }).map((r) => r.id), ["r2"]);
  assert.deepEqual(filterRules(rules, { ...start, scope: "personal" }).map((r) => r.id), ["r1"]);
  const types = new Map([["r2", new Set(["domain"])]]);
  assert.deepEqual(filterRules(rules, { ...start, type: "domain" }, types).map((r) => r.id), ["r2"]);
});

test("scope restrictions for assignment and management", () => {
  const devices = [device(), device({ id: "d2", userId: "other" }), device({ id: "d3", familyId: "f1", scope: "family" }), device({ id: "d4", status: "revoked" })];
  assert.deepEqual(eligibleDevices(rule(), devices, "u1").map((d) => d.id), ["d1"]);
  assert.deepEqual(eligibleDevices(rule({ scope: "family", familyId: "f1" }), devices, "u1").map((d) => d.id), ["d3"]);
  const families = [{ id: "f1", role: "member" }, { id: "f2", role: "admin" }];
  assert.equal(canManage(rule(), families), true);
  assert.equal(canManage(rule({ scope: "family", familyId: "f1" }), families), false);
  assert.equal(canManage(rule({ scope: "family", familyId: "f2" }), families), true);
});

test("website and application targets use the backend's validation", () => {
  const ok = parseTarget({ type: "domain", domain: " Example.COM. " }, []);
  assert.deepEqual(ok, { ok: true, value: { type: "domain", domain: "example.com" } });
  assert.equal(parseTarget({ type: "domain", domain: "https://example.com/x" }, []).ok, false);
  assert.equal(parseTarget({ type: "domain", domain: "EXAMPLE.com" }, [{ type: "domain", domain: "example.com" }]).ok, false);
  assert.equal(parseTarget({ type: "app", platform: "android", appIdentifier: "com.example.app" }, []).ok, true);
  assert.equal(parseTarget({ type: "app", platform: "android", appIdentifier: "not an id" }, []).ok, false);
  assert.equal(parseTarget({ type: "category", categoryId: "nope" }, []).ok, false);
});

test("category selection and labels", () => {
  const categoryId = "11111111-1111-1111-1111-111111111111";
  assert.equal(parseTarget({ type: "category", categoryId }, []).ok, true);
  assert.equal(parseTarget({ type: "category", categoryId }, [{ type: "category", categoryId }]).ok, false);
  const target = { id: "t", type: "category", categoryId, domain: null, platform: null, appIdentifier: null, selectionRef: null, deviceId: null };
  assert.equal(targetLabel(target, new Map([[categoryId, "Social Media"]])), "Category: Social Media");
  assert.equal(targetLabel(target, new Map()), "Category: unavailable");
});

test("schedule validation and readable form", () => {
  const schedule = { days: [1, 2], startTime: "22:00", endTime: "06:00", timezone: "Asia/Kolkata" };
  assert.equal(parseSchedule(schedule).ok, true);
  assert.equal(parseSchedule({ ...schedule, days: [] }).ok, false);
  assert.equal(parseSchedule({ ...schedule, endTime: "22:00" }).ok, false);
  assert.equal(parseSchedule({ ...schedule, timezone: "IST" }).ok, false);
  assert.equal(formatSchedule({ ...schedule, overnight: true }), "Mon, Tue, 22:00 to 06:00 next day (Asia/Kolkata)");
  assert.equal(scheduleSummary([]), "Always on");
});

test("navigation marks later sections and builds breadcrumbs", () => {
  assert.equal(NAV.length, 11);
  assert.deepEqual(NAV.filter((i) => i.ready).map((i) => i.slug), ["", "devices", "rules", "categories", "family", "accountability", "unlock-requests", "subscriptions", "activity", "analytics", "settings"]);
  assert.equal(isActive("/dashboard/devices/x", "devices"), true);
  assert.equal(isActive("/dashboard/devices", ""), false);
  assert.deepEqual(breadcrumbs("/dashboard/rules/new").map((c) => c.label), ["Dashboard", "Blocking Rules", "New"]);
  assert.equal(activityLabel({ category: "device_sync", event: "sync.applied", domain: null }), "Policy applied by device");
  assert.equal(activityLabel({ category: "block_attempt", event: "x", domain: "a.com" }), "Blocked attempt: a.com");
});

test("list loading follows every page and device sync is unwrapped", async () => {
  const calls = mock((url) => (url.includes("offset=0") ? { items: [1], hasMore: true } : { items: [2], hasMore: false }));
  assert.deepEqual(await fetchAll<number>("/api/devices?familyId=f"), { items: [1, 2], truncated: false });
  assert.equal(calls[1]?.url, "/api/devices?familyId=f&limit=100&offset=100");
  mock(() => ({ devices: { items: [sync()], hasMore: false } }));
  assert.equal((await listDeviceSync())[0]?.deviceId, "d1");
});

test("writes call the existing routes with the backend's fields", async () => {
  const calls = mock(() => ({ deviceId: "d1", ruleId: "r1" }));
  await registerDevice({ platform: "android", name: "Phone" });
  await renameDevice("d1", "New");
  await revokeDevice("d1");
  await createRule({ name: "Evenings" });
  await updateRule("r1", { enabled: false });
  await assignDevice("r1", "d1");
  await deleteRule("r1");
  assert.deepEqual(
    calls.map((c) => `${c.method} ${c.url}`),
    [
      "POST /api/devices",
      "PATCH /api/devices/d1",
      "DELETE /api/devices/d1",
      "POST /api/blocking-rules",
      "PATCH /api/blocking-rules/r1",
      "POST /api/blocking-rules/r1/devices",
      "DELETE /api/blocking-rules/r1",
    ],
  );
  assert.deepEqual(calls[4]?.body, { enabled: false });
  assert.deepEqual(calls[5]?.body, { deviceId: "d1" });
});

test("rule bundles gather targets, schedules and assignments", async () => {
  mock((url) => ({ items: url.includes("/devices?") ? [{ deviceId: "d1", assignedAt: "" }] : [], hasMore: false }));
  const [bundle] = await loadRuleBundles([rule()]);
  assert.equal(bundle?.assignments[0]?.deviceId, "d1");
  assert.deepEqual(bundle?.targets, []);
});

test("quota and summary come straight from the backend", async () => {
  const calls = mock(() => []);
  await getQuota("f1");
  await getSummary();
  assert.deepEqual(calls.map((c) => c.url), ["/api/quota?familyId=f1", "/api/analytics/summary"]);
});

test("unauthorized and failed actions surface the backend error", async () => {
  failWith("AUTHORIZATION_ERROR", "You are not allowed to manage this device", 403);
  await assert.rejects(revokeDevice("d1"), (e: ApiError) => e.status === 403);
  failWith("INTERNAL_ERROR", "Something went wrong", 500);
  await assert.rejects(getSummary(), (e: ApiError) => e.status === 500);
});

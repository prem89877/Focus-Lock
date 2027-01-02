// Frontend Phase 5: pure logic and API calls with a mocked fetch. There is no DOM test framework.
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { breadcrumbs } from "../src/config/navigation.ts";
import {
  activityOutcome,
  describeActivity,
  earliestDay,
  groupDays,
  hasEvents,
  metric,
  ownDevices,
  presetRange,
  rangeError,
  scopeParams,
} from "../src/features/app/insights.ts";
import { getFamilyStats, getStats, getSyncReport, listActivityPage, query } from "../src/services/insights.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const NOW = Date.parse("2027-01-02T12:00:00Z");

function mock(data: unknown) {
  const calls: { url: string; method: string }[] = [];
  globalThis.fetch = async (input, init) => {
    calls.push({ url: String(input), method: init?.method ?? "GET" });
    return Response.json({ success: true, data, message: "ok" });
  };
  return calls;
}

const day = (date: string, blockedAttempts: number) => ({
  date,
  blockedAttempts,
  enforcementEvents: 1,
  approvedUnlocks: 0,
  emergencyUnlocks: 0,
});

test("date presets are UTC days and invalid ranges are rejected", () => {
  assert.deepEqual(presetRange("today", NOW), { preset: "today", from: "2027-01-02", to: "2027-01-02" });
  assert.equal(presetRange("7", NOW).from, "2026-12-27");
  assert.equal(presetRange("30", NOW).from, "2026-12-04");
  assert.deepEqual(presetRange("all", NOW), { preset: "all", from: "", to: "" });
  assert.equal(rangeError(presetRange("90", NOW), NOW), null);
  assert.match(rangeError({ from: "2027-01-02", to: "2027-01-01" }, NOW)!, /after/);
  assert.match(rangeError({ from: "2027-01-01", to: "2027-01-03" }, NOW)!, /future/);
  assert.match(rangeError({ from: "2026-01-01", to: "2027-01-01" }, NOW)!, /90 days/);
  assert.match(rangeError({ from: "", to: "2027-01-01" }, NOW)!, /both/);
  assert.equal(rangeError({ from: earliestDay(NOW), to: "2027-01-02" }, NOW), null);
});

test("weekly and monthly grouping adds each day exactly once", () => {
  const days = [day("2026-12-31", 2), day("2027-01-01", 3), day("2027-01-04", 5)];
  assert.deepEqual(
    groupDays(days, "week").map((r) => [r.date, r.blockedAttempts, r.days]),
    [["2026-12-28", 5, 2], ["2027-01-04", 5, 1]],
  );
  assert.deepEqual(groupDays(days, "month").map((r) => [r.date, r.blockedAttempts]), [["2026-12", 2], ["2027-01", 8]]);
  assert.equal(groupDays(days, "day").length, 3);
});

test("zero, loading and failure are shown differently", () => {
  assert.equal(metric(0, undefined), 0);
  assert.equal(metric(undefined, undefined), "…");
  assert.equal(metric(undefined, new Error("x")), "Unavailable");
  assert.equal(hasEvents({ blockedAttempts: 0, enforcementEvents: 0, approvedUnlocks: 0, emergencyUnlocks: 0 }), false);
});

test("outcomes never claim success that was not reported", () => {
  assert.equal(activityOutcome({ category: "block_attempt", event: "x" })?.tone, "idle");
  assert.equal(activityOutcome({ category: "device_sync", event: "policy.published" })?.tone, "warn");
  assert.equal(activityOutcome({ category: "device_sync", event: "sync.failed" })?.tone, "bad");
  assert.equal(activityOutcome({ category: "rule_change", event: "rule.updated" }), null);
  const base = { id: "a", deviceId: null, ruleId: null, familyId: null, domain: null, occurredAt: "2027-01-01T00:00:00Z" };
  assert.equal(describeActivity({ ...base, category: "unlock", event: "unlock.requested" }), "Unlock requested");
  assert.equal(describeActivity({ ...base, category: "rule_change", event: "rule.new_thing" }), "Rule new thing");
});

test("only supported filters are sent, and personal scope never carries a family", async () => {
  assert.equal(query({ from: "", category: undefined, offset: 0 }), "?offset=0");
  assert.deepEqual(scopeParams("personal", "f1"), { scope: "personal", familyId: undefined });
  assert.deepEqual(scopeParams("family", "f1"), { scope: "family", familyId: "f1" });
  const calls = mock({ items: [], limit: 20, offset: 20, hasMore: false });
  await listActivityPage({ category: "unlock", deviceId: "", sort: "asc", limit: 20, offset: 20 });
  assert.deepEqual(calls, [{ url: "/api/activity?category=unlock&sort=asc&limit=20&offset=20", method: "GET" }]);
});

test("statistics use the existing routes and only read", async () => {
  let calls = mock({ days: [], events: {}, members: [] });
  await getStats({ from: "2027-01-01", to: "2027-01-02", scope: "family" });
  await getSyncReport({ from: "2027-01-01" });
  await getFamilyStats("f/1", {});
  assert.deepEqual(calls.map((c) => c.url), [
    "/api/analytics/summary?from=2027-01-01&to=2027-01-02&scope=family",
    "/api/analytics/sync?from=2027-01-01&limit=100",
    "/api/families/f%2F1/analytics",
  ]);
  assert.ok(calls.every((c) => c.method === "GET"));
  calls = mock({});
  await assert.rejects(getStats(), { code: "BAD_RESPONSE" });
});

test("server errors reach the screen as errors, not empty data", async () => {
  globalThis.fetch = async () =>
    Response.json({ success: false, error: { code: "AUTHORIZATION_ERROR", message: "Not allowed" } }, { status: 403 });
  await assert.rejects(getFamilyStats("f1", {}), { status: 403, message: "Not allowed" });
});

test("new pages have breadcrumbs", () => {
  assert.equal(breadcrumbs("/dashboard/activity").at(-1)?.label, "Activity Logs");
  assert.equal(breadcrumbs("/dashboard/analytics").at(-1)?.label, "Analytics");
});

test("another member's device is not counted as your own", () => {
  assert.deepEqual(ownDevices([{ id: "mine" }, { id: "theirs" }], [{ deviceId: "mine" }]), [{ id: "mine" }]);
});

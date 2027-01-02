import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { breadcrumbs } from "../src/config/navigation.ts";
import {
  cleanCode,
  countdown,
  memberActions,
  splitApprovals,
  stageView,
  statusView,
  unlockActions,
  unlockSteps,
} from "../src/features/app/family-status.ts";
import { ApiError } from "../src/services/api-client.ts";
import {
  acceptFamilyInvitation,
  completeCooldown,
  createFamily,
  createUnlock,
  decideUnlock,
  listUnlocks,
  setUnlockPolicy,
  type Approval,
} from "../src/services/family.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function mock(reply: unknown, status = 200) {
  const calls: { url: string; method: string; body: unknown }[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, method: init.method ?? "GET", body: init.body ? JSON.parse(String(init.body)) : undefined });
    return new Response(JSON.stringify(reply), { status });
  }) as typeof fetch;
  return calls;
}
const success = (data: unknown) => ({ success: true, data, message: "ok" });

test("member controls follow the backend role rules", () => {
  assert.deepEqual(memberActions("owner", "me", { userId: "a", role: "admin" }), { changeRole: true, remove: true });
  assert.deepEqual(memberActions("admin", "me", { userId: "a", role: "member" }), { changeRole: false, remove: true });
  assert.deepEqual(memberActions("admin", "me", { userId: "a", role: "admin" }), { changeRole: false, remove: false });
  assert.deepEqual(memberActions("member", "me", { userId: "a", role: "member" }), { changeRole: false, remove: false });
  assert.deepEqual(memberActions("owner", "me", { userId: "me", role: "owner" }), { changeRole: false, remove: false });
});

test("statuses keep approval, activation and application apart", () => {
  assert.equal(statusView("approved").label, "Approved and activated");
  assert.equal(statusView("expired").tone, "idle");
  assert.equal(statusView("something_new").label, "something new");
  assert.equal(stageView("policy_delivered").tone, "warn");
  assert.equal(stageView("applied").tone, "ok");
  assert.equal(stageView("unexpected").label, "Enforcement unknown");
  const done = (stage: string) =>
    unlockSteps({ approvedAt: "2027-01-02T00:00:00Z", enforcement: { stage, lastDeviceReportAt: null } }).map((s) => s.done);
  assert.deepEqual(done("awaiting_policy"), [true, false, false, false]);
  assert.deepEqual(done("policy_delivered"), [true, true, true, false]);
  assert.deepEqual(done("device_failed"), [true, false, false, false]);
  assert.deepEqual(done("restoration_applied"), [true, true, true, true]);
});

test("a finished countdown never enables activation by itself", () => {
  assert.equal(unlockActions({ status: "cooling_down", canComplete: false }).complete, false);
  assert.equal(unlockActions({ status: "cooling_down", canComplete: true }).complete, true);
  assert.equal(unlockActions({ status: "expired", canComplete: true }).complete, false);
  assert.equal(unlockActions({ status: "approved", canComplete: false }).end, true);
  const end = "2027-01-02T00:30:00Z";
  assert.equal(countdown(end, Date.parse("2027-01-02T00:00:00Z")), "30:00");
  assert.equal(countdown(end, Date.parse("2027-01-02T01:00:00Z")), null);
  assert.equal(countdown(null, 0), null);
});

test("family emergency and partner approvals stay separate", () => {
  const item = (type: string, status: string) => ({ requestId: `${type}-${status}`, type, status }) as Approval;
  const all = [item("emergency", "pending"), item("standard", "pending"), item("standard", "approved")];
  assert.deepEqual(splitApprovals(all, "family").pending.map((a) => a.type), ["emergency"]);
  assert.equal(splitApprovals(all, "family").open.length, 0);
  assert.equal(splitApprovals(all, "partner").pending.length, 1);
  assert.equal(splitApprovals(all, "partner").open.length, 1);
});

test("calls use the existing routes, methods and payloads", async () => {
  const calls = mock(success({}));
  await createFamily("Home");
  await acceptFamilyInvitation("abc");
  await createUnlock({ ruleId: "r", deviceId: "d", type: "emergency", reasonCode: "work" });
  await completeCooldown("q");
  await decideUnlock("q", false);
  await listUnlocks("pending", 10);
  await setUnlockPolicy("r", { mode: "cooldown" });
  assert.deepEqual(
    calls.map((c) => `${c.method} ${c.url}`),
    [
      "POST /api/families",
      "POST /api/family-invitations/abc/accept",
      "POST /api/unlock-requests",
      "POST /api/unlock-requests/q/complete",
      "POST /api/unlock-approvals/q/decision",
      "GET /api/unlock-requests?limit=10&offset=10&status=pending",
      "PUT /api/blocking-rules/r/unlock-policy",
    ],
  );
  assert.deepEqual(calls[2]!.body, { ruleId: "r", deviceId: "d", type: "emergency", reasonCode: "work" });
  assert.deepEqual(calls[4]!.body, { approve: false });
});

test("backend refusals reach the caller unchanged", async () => {
  mock({ success: false, error: { code: "CONFLICT", message: "Today's emergency unlock has already been used" } }, 409);
  await assert.rejects(
    createUnlock({ ruleId: "r", deviceId: "d", type: "emergency", reasonCode: "other" }),
    (error: ApiError) => error.status === 409 && error.message.includes("already been used"),
  );
});

test("invitation codes and breadcrumbs", () => {
  assert.equal(cleanCode(" ab c\n"), "abc");
  assert.equal(breadcrumbs("/dashboard/family/approvals").at(-1)!.label, "Approvals");
});

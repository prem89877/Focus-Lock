// Unit tests with an in-memory Supabase stand-in. RLS, rule quotas, row locking, job claiming,
// policy versioning and credential checks live in the database: see supabase/tests.
import assert from "node:assert/strict";
import { test } from "node:test";

import { parseCronSecret } from "../src/config/env.ts";
import { deviceRoute, route } from "../src/lib/api/handler.ts";
import { ok } from "../src/lib/api/response.ts";
import { dbError } from "../src/lib/errors/db-error.ts";
import { resetRateLimits } from "../src/lib/security/rate-limit.ts";
import { generateToken, hashToken } from "../src/lib/security/tokens.ts";
import type { Db } from "../src/lib/supabase/types.ts";
import * as categories from "../src/modules/categories/service.ts";
import * as sync from "../src/modules/device-sync/service.ts";
import { compilePolicy } from "../src/modules/policies/compiler.ts";
import { assertWorkerRequest, runPolicyWorker } from "../src/modules/policies/worker.ts";
import * as schemas from "../src/modules/rules/schemas.ts";
import * as rules from "../src/modules/rules/service.ts";

const ME = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const FAMILY = "33333333-3333-4333-8333-333333333333";
const RULE = "44444444-4444-4444-8444-444444444444";
const ID_A = "55555555-5555-4555-8555-555555555555";
const ID_B = "66666666-6666-4666-8666-666666666666";

type Row = Record<string, unknown>;
type Reply = { data?: unknown; error?: unknown };

function fakeDb(tables: Record<string, Row[]> = {}, rpcs: Record<string, Reply | Reply[]> = {}) {
  const calls: { fn: string; args: Row }[] = [];
  const from = (table: string) => {
    let rows = [...(tables[table] ?? [])];
    const keep = (match: (row: Row) => boolean) => {
      rows = rows.filter(match);
      return query;
    };
    const query = {
      select: () => query,
      order: () => query,
      eq: (column: string, value: unknown) => keep((row) => row[column] === value),
      not: (column: string) => keep((row) => (row[column] ?? null) !== null),
      range: (start: number, end: number) => {
        rows = rows.slice(start, end + 1);
        return query;
      },
      maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
      then: (resolve: (result: Reply) => unknown) => Promise.resolve({ data: rows, error: null }).then(resolve),
    };
    return query;
  };
  const rpc = async (fn: string, args: Row = {}) => {
    calls.push({ fn, args });
    const reply = rpcs[fn];
    // An array is a queue of replies, one per call.
    const next = Array.isArray(reply) ? reply.shift() : reply;
    return { data: null, error: null, ...next };
  };
  return { db: { from, rpc } as unknown as Db, calls };
}

const rule = (extra: Row = {}) => ({ id: RULE, user_id: ME, family_id: null, name: "Focus", is_enabled: true, ...extra });
const called = (calls: { fn: string }[]) => calls.map((c) => c.fn);

test("categories hide inactive rows and paginate", async () => {
  const { db } = fakeDb({
    blocking_categories: [
      { id: ID_A, code: "a", name: "A", is_active: true },
      { id: ID_B, code: "b", name: "B", is_active: true },
      { id: RULE, code: "c", name: "C", is_active: false },
    ],
  });
  const page = await categories.listCategories(db, { limit: 1, offset: 0 });
  assert.equal(page.items.length, 1);
  assert.equal(page.hasMore, true);
  await assert.rejects(categories.getCategory(db, RULE), { code: "NOT_FOUND" });
});

test("domains are normalized; URLs, wildcards and IPs are rejected", () => {
  const parse = (domain: string) => schemas.createTargetSchema.safeParse({ type: "domain", domain });
  assert.deepEqual(parse(" Example.COM. ").data, { type: "domain", domain: "example.com" });
  for (const bad of ["https://example.com", "example.com/a", "*.example.com", "10.0.0.1", "localhost", "a.com:80"]) {
    assert.equal(parse(bad).success, false, bad);
  }
});

test("app identifiers are validated per platform", () => {
  const valid = (platform: string, appIdentifier: string) =>
    schemas.createTargetSchema.safeParse({ type: "app", platform, appIdentifier }).success;
  assert.equal(valid("android", "com.example.app"), true);
  assert.equal(valid("windows", "Game.EXE"), true);
  assert.equal(valid("windows", "com.example"), false);
  assert.equal(valid("ios", "com.example.app"), false);
});

test("schedules allow overnight windows and reject bad values", () => {
  const base = { days: [1, 5], startTime: "22:00", endTime: "06:00", timezone: "Asia/Kolkata" };
  const valid = (change: object) => schemas.scheduleSchema.safeParse({ ...base, ...change }).success;
  assert.equal(valid({}), true);
  assert.equal(valid({ endTime: "24:00", timezone: "UTC" }), true);
  for (const bad of [{ days: [0] }, { days: [] }, { startTime: "24:00" }, { endTime: "22:00" }, { timezone: "Mars/Base" }]) {
    assert.equal(valid(bad), false, JSON.stringify(bad));
  }
});

test("rule scope cannot be changed through an update", () => {
  assert.equal(schemas.updateRuleSchema.safeParse({ name: "x", familyId: FAMILY }).success, false);
  assert.equal(schemas.updateRuleSchema.safeParse({}).success, false);
});

test("another user's personal rule cannot be modified", async () => {
  const { db, calls } = fakeDb({ blocking_rules: [rule({ user_id: OTHER })] });
  await assert.rejects(rules.updateRule(db, ME, RULE, { enabled: false }), { code: "AUTHORIZATION_ERROR" });
  await assert.rejects(rules.deleteRule(db, ME, RULE), { code: "AUTHORIZATION_ERROR" });
  assert.deepEqual(calls, []);
});

test("family rules need owner or admin; outsiders cannot create them", async () => {
  const membership = (role: string) => ({ family_id: FAMILY, user_id: ME, status: "active", role });
  const member = fakeDb({
    blocking_rules: [rule({ user_id: null, family_id: FAMILY })],
    family_memberships: [membership("member")],
  });
  await assert.rejects(rules.assignDevice(member.db, ME, RULE, ID_A), { code: "AUTHORIZATION_ERROR" });
  const outsider = fakeDb();
  await assert.rejects(rules.createRule(outsider.db, ME, { name: "x", familyId: FAMILY }), { code: "NOT_FOUND" });
  assert.deepEqual([...member.calls, ...outsider.calls], []);
});

test("a target or schedule of another rule cannot be removed through this rule", async () => {
  const { db, calls } = fakeDb({
    blocking_rules: [rule()],
    rule_targets: [{ id: ID_A, rule_id: ID_B }],
    rule_schedules: [{ id: ID_A, rule_id: ID_B }],
  });
  await assert.rejects(rules.removeTarget(db, ME, RULE, ID_A), { code: "NOT_FOUND" });
  await assert.rejects(rules.removeSchedule(db, ME, RULE, ID_A), { code: "NOT_FOUND" });
  assert.deepEqual(calls, []);
});

test("targets are added through the database function with only their own fields", async () => {
  const { db, calls } = fakeDb({ blocking_rules: [rule()] }, { add_rule_target: { data: ID_A } });
  assert.deepEqual(await rules.addTarget(db, ME, RULE, { type: "domain", domain: "example.com" }), { targetId: ID_A });
  assert.deepEqual(calls[0]?.args, { p_rule_id: RULE, p_target_type: "domain", p_domain: "example.com" });
});

test("rule quota errors from the database trigger are reported safely", async () => {
  const { db } = fakeDb({}, { create_blocking_rule: { error: { code: "FL001", details: "personal_rules" } } });
  await assert.rejects(rules.createRule(db, ME, { name: "x" }), {
    code: "CONFLICT",
    message: "Plan limit reached for personal blocking rules",
  });
  assert.equal(dbError({ code: "FL001", message: "an active Family plan is required" }).code, "CONFLICT");
});

const input = (rulesList: unknown[]) => ({
  schema_version: 1,
  device_id: ID_A,
  platform: "android",
  scope: { type: "user", id: ME },
  rules: rulesList,
  expires_at: null,
});
const compiled = (rule_id: string, domains: string[]) => ({
  rule_id,
  revision: 1,
  domains,
  apps: [],
  ios_selections: [],
  schedules: [],
});

test("policy compilation does not depend on row order", () => {
  const one = compilePolicy(input([compiled(ID_B, ["b.com", "a.com", "a.com"]), compiled(RULE, [])]));
  const two = compilePolicy(input([compiled(RULE, []), compiled(ID_B, ["a.com", "b.com"])]));
  assert.equal(JSON.stringify(one), JSON.stringify(two));
  assert.deepEqual(one.rules[1]?.domains, ["a.com", "b.com"]);
  assert.deepEqual(one.unlocks, []);
  assert.throws(() => compilePolicy({ ...input([]), schema_version: 2 }));
});

const job = (id: string) => ({ job_id: id, claim_token: ME });

test("the worker completes jobs and isolates a failing one", async () => {
  const { db, calls } = fakeDb(
    {},
    {
      claim_policy_jobs: [{ data: [job(ID_A), job(ID_B)] }, { data: [] }],
      get_policy_build_input: [{ data: { nonsense: true } }, { data: input([]) }],
      fail_policy_job: { data: "pending" },
      complete_policy_job: { data: RULE },
    },
  );
  const summary = await runPolicyWorker(db, { workerId: "test" });
  assert.equal(summary.claimed, 2);
  assert.equal(summary.retry, 1);
  assert.equal(summary.succeeded, 1);
  assert.equal(calls.find((c) => c.fn === "fail_policy_job")?.args.p_error_code, "invalid_build_input");
  assert.equal(called(calls).includes("reconcile_policy_jobs"), false);
});

test("a lost lease is not reported as a failure", async () => {
  const { db, calls } = fakeDb(
    {},
    {
      claim_policy_jobs: [{ data: [job(ID_A)] }, { data: [] }],
      get_policy_build_input: { error: { code: "42501" } },
    },
  );
  assert.equal((await runPolicyWorker(db, { workerId: "test" })).lost, 1);
  assert.equal(called(calls).includes("fail_policy_job"), false);
});

test("the worker stops at its job limit", async () => {
  const { db, calls } = fakeDb(
    {},
    {
      claim_policy_jobs: { data: [job(ID_A)] },
      get_policy_build_input: { data: input([]) },
      complete_policy_job: { data: RULE },
    },
  );
  assert.equal((await runPolicyWorker(db, { workerId: "test", maxJobs: 3 })).claimed, 3);
  assert.equal(called(calls).filter((fn) => fn === "claim_policy_jobs").length, 3);
});

test("worker invocation needs the exact secret", () => {
  const secret = "s".repeat(32);
  const request = (value?: string) =>
    new Request("https://app.example/w", { headers: value ? { authorization: value } : {} });
  assertWorkerRequest(request(`Bearer ${secret}`), secret);
  for (const bad of [undefined, secret, `Bearer ${secret}x`]) {
    assert.throws(() => assertWorkerRequest(request(bad), secret), { code: "AUTHENTICATION_ERROR" });
  }
  assert.throws(() => parseCronSecret({ CRON_SECRET: "short" }));
});

test("device credentials come only from a well-formed bearer header", () => {
  resetRateLimits();
  const token = generateToken();
  const request = (value: string) => new Request("https://app.example/p", { headers: { authorization: value } });
  assert.equal(sync.authenticateRequest(request(`Bearer ${token}`), "t", 10), hashToken(token));
  for (const bad of ["", token, "Bearer abc", `Basic ${token}`, `Bearer ${token} x`]) {
    assert.throws(() => sync.authenticateRequest(request(bad), "t", 10), { code: "AUTHENTICATION_ERROR" });
  }
  assert.throws(() => sync.authenticateRequest(request(`Bearer ${token}`), "u", 0), { code: "RATE_LIMITED" });
});

test("policy fetch reports not ready, update and up to date", async () => {
  const row = { version: 3, schema_version: 1, checksum_hex: "a".repeat(64), document_text: "{}", generated_at: "t" };
  const { db } = fakeDb({}, { fetch_device_policy: [{ data: [] }, { data: [row] }, { data: [row] }, { data: [row] }] });
  assert.equal((await sync.fetchPolicy(db, "h", {})).status, "not_ready");
  assert.equal((await sync.fetchPolicy(db, "h", { knownVersion: 99 })).status, "update");
  assert.equal((await sync.fetchPolicy(db, "h", { knownVersion: 3 })).status, "up_to_date");
  assert.equal((await sync.fetchPolicy(db, "h", { knownVersion: 3, knownChecksum: "b".repeat(64) })).status, "update");
});

test("rejected or revoked credentials and stale reports are mapped", async () => {
  const { db } = fakeDb(
    {},
    {
      fetch_device_policy: { error: { code: "42501" } },
      verify_device_credential: { data: null },
      report_device_sync: { error: { code: "22023" } },
    },
  );
  await assert.rejects(sync.fetchPolicy(db, "h", {}), { code: "AUTHENTICATION_ERROR" });
  await assert.rejects(sync.syncStatus(db, "h"), { code: "AUTHENTICATION_ERROR" });
  const report = { sequence: 1, version: 1, checksum: "a".repeat(64), outcome: "applied" as const };
  await assert.rejects(sync.acknowledgePolicy(db, "h", report), { code: "CONFLICT" });
  assert.equal(sync.acknowledgeSchema.safeParse(report).success, true);
  assert.equal(sync.acknowledgeSchema.safeParse({ ...report, outcome: "failed" }).success, false);
  assert.equal(sync.acknowledgeSchema.safeParse({ ...report, deviceId: ID_A }).success, false);
});

test("sync status reads only the authenticated device", async () => {
  const { db } = fakeDb(
    { device_sync_states: [{ device_id: ID_B, status: "applied" }, { device_id: ID_A, status: "failed" }] },
    { verify_device_credential: { data: ID_A } },
  );
  assert.equal((await sync.syncStatus(db, "h")).status, "failed");
});

test("bearer routes accept a foreign Origin; cookie routes do not", async () => {
  const request = () => new Request("https://app.example/x", { method: "POST", headers: { origin: "chrome-extension://abc" } });
  assert.equal((await deviceRoute(async () => ok(null))(request())).status, 200);
  assert.equal((await route(async () => ok(null))(request(), { params: Promise.resolve({}) })).status, 403);
});

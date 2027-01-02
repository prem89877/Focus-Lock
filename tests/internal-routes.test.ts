// HTTP-level tests for the cron and webhook route handlers. Supabase is faked at the fetch layer,
// so the handlers, auth, env validation and supabase-js run as they do in production.
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

import * as maintenance from "../src/app/api/internal/maintenance/route.ts";
import * as worker from "../src/app/api/internal/policy-worker/route.ts";
import * as webhook from "../src/app/api/webhooks/razorpay/route.ts";
import { resetRateLimits } from "../src/lib/security/rate-limit.ts";

const SECRET = "cron_secret_for_tests_0123456789abcdef";
const realFetch = globalThis.fetch;
let calls: string[] = [];
let replies: Record<string, unknown> = {};
let failing = new Set<string>();

beforeEach(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "http://supabase.test";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "sb_secret_test";
  process.env.CRON_SECRET = SECRET;
  process.env.RAZORPAY_WEBHOOK_SECRET = "test_webhook_secret_value";
  calls = [];
  replies = {};
  failing = new Set();
  resetRateLimits();
  globalThis.fetch = async (input) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    assert.equal(url.host, "supabase.test");
    const fn = url.pathname.split("/").pop() as string;
    calls.push(fn);
    if (failing.has(fn)) return Response.json({ code: "XX000", message: "internal detail" }, { status: 500 });
    return Response.json(replies[fn] ?? null);
  };
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

const call = (path: string, token: string | null = SECRET, method = "GET") =>
  new Request(`http://app.test${path}`, {
    method,
    headers: token === null ? {} : { authorization: `Bearer ${token}` },
  });

const routes = [
  ["maintenance", maintenance, "/api/internal/maintenance"],
  ["policy-worker", worker, "/api/internal/policy-worker"],
] as const;

for (const [name, mod, path] of routes) {
  test(`${name}: a missing or wrong secret is 401 and touches nothing`, async () => {
    for (const token of [null, "wrong", `${SECRET}x`]) {
      assert.equal((await mod.GET(call(path, token))).status, 401);
    }
    assert.deepEqual(calls, []);
  });

  test(`${name}: a short CRON_SECRET fails closed`, async () => {
    process.env.CRON_SECRET = "short";
    const response = await mod.GET(call(path, "short"));
    assert.ok(response.status >= 500);
    assert.deepEqual(calls, []);
  });

  test(`${name}: the 31st call in a minute is 429`, async () => {
    for (let i = 0; i < 30; i++) assert.equal((await mod.GET(call(path, "wrong"))).status, 401);
    assert.equal((await mod.GET(call(path))).status, 429);
    assert.deepEqual(calls, []);
  });
}

test("maintenance: GET and POST run the three steps in order and return counts", async () => {
  replies = { advance_unlock_requests: 2, expire_subscriptions: 1, purge_expired_activity: { activity_logs: 3 } };
  for (const method of ["GET", "POST"] as const) {
    calls = [];
    const response = await maintenance[method](call("/api/internal/maintenance", SECRET, method));
    assert.equal(response.status, 200);
    const body = JSON.stringify(await response.json());
    assert.match(body, /"unlocksExpired":2/);
    assert.match(body, /"subscriptionsExpired":1/);
    assert.deepEqual(calls, ["advance_unlock_requests", "expire_subscriptions", "purge_expired_activity"]);
  }
});

test("maintenance: a purge failure is an error, after expiry already ran, with no leak", async () => {
  failing.add("purge_expired_activity");
  const response = await maintenance.GET(call("/api/internal/maintenance"));
  assert.ok(response.status >= 500);
  assert.doesNotMatch(await response.text(), /internal detail/);
  assert.deepEqual(calls.slice(0, 2), ["advance_unlock_requests", "expire_subscriptions"]);
});

test("policy-worker: an empty queue is 200 and does not reconcile by default", async () => {
  replies = { claim_policy_jobs: [], get_policy_job_health: [] };
  const response = await worker.POST(call("/api/internal/policy-worker", SECRET, "POST"));
  assert.equal(response.status, 200);
  assert.match(JSON.stringify(await response.json()), /"claimed":0/);
  assert.ok(!calls.includes("reconcile_policy_jobs"));
});

test("policy-worker: reconcile=true queues missing jobs first", async () => {
  replies = { reconcile_policy_jobs: 4, claim_policy_jobs: [], get_policy_job_health: [] };
  const response = await worker.GET(call("/api/internal/policy-worker?reconcile=true"));
  assert.match(JSON.stringify(await response.json()), /"reconciled":4/);
  assert.equal(calls[0], "reconcile_policy_jobs");
});

test("policy-worker: a claim failure is an error with no leak", async () => {
  failing.add("claim_policy_jobs");
  const response = await worker.GET(call("/api/internal/policy-worker"));
  assert.ok(response.status >= 500);
  assert.doesNotMatch(await response.text(), /internal detail/);
});

const hook = (headers: Record<string, string>) =>
  new Request("http://app.test/api/webhooks/razorpay", {
    method: "POST",
    headers,
    body: JSON.stringify({ event: "payment.captured", created_at: 1, payload: {} }),
  });

test("webhook: a missing or bad signature is rejected and touches nothing", async () => {
  for (const headers of [{} as Record<string, string>, { "x-razorpay-signature": "0".repeat(64), "x-razorpay-event-id": "evt_1" }]) {
    const { status } = await webhook.POST(hook(headers));
    assert.ok(status >= 400 && status < 500, String(status));
  }
  assert.deepEqual(calls, []);
});

test("webhook: without a configured secret it is 503", async () => {
  process.env.RAZORPAY_WEBHOOK_SECRET = "";
  assert.equal((await webhook.POST(hook({}))).status, 503);
  assert.deepEqual(calls, []);
});

// Application-layer tests with an in-memory Supabase and a mocked Razorpay. Timing, limits,
// concurrency, authorization of decisions, quotas and payment state live in the database and are
// covered by supabase/tests (004, 005) on a disposable Postgres, not here.
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { beforeEach, test } from "node:test";

import type { Db } from "../src/lib/supabase/types.ts";
import * as partners from "../src/modules/accountability/service.ts";
import { billingConfig, type BillingConfig } from "../src/modules/payments/config.ts";
import { createRazorpay, verifyWebhookSignature, type Razorpay } from "../src/modules/payments/razorpay.ts";
import * as payments from "../src/modules/payments/service.ts";
import * as subscriptions from "../src/modules/subscriptions/service.ts";
import * as unlocks from "../src/modules/unlocks/service.ts";

const ME = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const FAMILY = "33333333-3333-4333-8333-333333333333";
const ID = "44444444-4444-4444-8444-444444444444";
const DEVICE = "55555555-5555-4555-8555-555555555555";
const DAY = 86_400_000;
const iso = (offset: number) => new Date(Date.now() + offset).toISOString();

type Row = Record<string, unknown>;
type Reply = { data?: unknown; error?: unknown };

function fakeDb(tables: Record<string, Row[]> = {}, rpcs: Record<string, Reply> = {}) {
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
      limit: () => query,
      range: () => query,
      eq: (c: string, v: unknown) => keep((r) => r[c] === v),
      in: (c: string, v: unknown[]) => keep((r) => v.includes(r[c])),
      gt: (c: string, v: string) => keep((r) => String(r[c]) > v),
      maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
      then: (resolve: (result: Reply) => unknown) => Promise.resolve({ data: rows, error: null }).then(resolve),
    };
    return query;
  };
  const rpc = async (fn: string, args: Row = {}) => {
    calls.push({ fn, args });
    return { data: null, error: null, ...rpcs[fn] };
  };
  return { db: { from, rpc } as unknown as Db, calls };
}
const dbFail = (code: string): Reply => ({ error: { code, message: "internal detail" } });

const KEY_SECRET = "test_key_secret_value";
const HOOK_SECRET = "test_webhook_secret_value";
const hmac = (message: string, secret: string) => createHmac("sha256", secret).update(message).digest("hex");
const billing: BillingConfig = { currency: "INR", periodDays: 30, prices: { premium_individual: 9900, family: 19900 } };
const paidAt = Math.floor(Date.now() / 1000) - 60;
const payment = (extra: Row = {}) => ({
  id: "pay_1", order_id: "order_1", amount: 9900, currency: "INR", status: "captured", created_at: paidAt, ...extra,
});

function fakeRazorpay(pay: Row = payment()) {
  const orders: Row[] = [];
  const razorpay = {
    keyId: "rzp_test_abc",
    keySecret: KEY_SECRET,
    createOrder: async (o: { amount: number; currency: string }) => {
      orders.push(o);
      return { id: "order_new", amount: o.amount, currency: o.currency };
    },
    fetchPayment: async () => pay,
  } as unknown as Razorpay;
  return { razorpay, orders };
}

const record = (extra: Row = {}) => ({
  subscription_id: ID, provider_order_id: "order_1", payer_user_id: ME,
  amount_minor: 9900, currency: "INR", status: "created", ...extra,
});
const signed = { orderId: "order_1", paymentId: "pay_1", signature: hmac("order_1|pay_1", KEY_SECRET) };

function payDeps(tables: Record<string, Row[]>, pay?: Row, rpcs?: Record<string, Reply>) {
  const { db, calls } = fakeDb(tables, rpcs);
  const { razorpay, orders } = fakeRazorpay(pay);
  return { deps: { db, admin: () => db, razorpay, billing }, calls, orders };
}
const ownTables = () => ({ payment_records: [record()], subscriptions: [{ id: ID, family_id: null }] });

beforeEach(() => {
  console.error = () => {};
});

// --- Accountability partners ---

test("partner invitation stores only a hash and refuses self and duplicate invitations", async () => {
  const { db, calls } = fakeDb(
    { accountability_partners: [{ user_id: ME, status: "pending", invited_email: "a@b.co", expires_at: iso(DAY) }] },
    { invite_accountability_partner: { data: ID } },
  );
  const user = { id: ME, email: "me@b.co" };
  await assert.rejects(partners.invitePartner(db, user, "me@b.co"), { code: "VALIDATION_ERROR" });
  await assert.rejects(partners.invitePartner(db, user, "a@b.co"), { code: "CONFLICT" });
  const { token } = await partners.invitePartner(db, user, "new@b.co");
  assert.equal(calls.length, 1);
  assert.notEqual(calls[0]!.args.p_token_hash, token);
  assert.equal(calls[0]!.args.p_invited_email, "new@b.co");
});

test("bad tokens, foreign invitations and foreign partnerships are rejected", async () => {
  const { db } = fakeDb({}, {
    accept_accountability_invitation: dbFail("22023"),
    revoke_accountability_partner: dbFail("42501"),
  });
  await assert.rejects(partners.acceptPartnerInvitation(db, "short"), { code: "VALIDATION_ERROR" });
  await assert.rejects(partners.acceptPartnerInvitation(db, "a".repeat(43)), { code: "VALIDATION_ERROR" });
  await assert.rejects(partners.revokePartnership(db, ID), { code: "NOT_FOUND" });
});

test("expired pending invitations are labelled and no token data is returned", async () => {
  const { db } = fakeDb(
    { accountability_partners: [{ id: ID, expires_at: iso(-DAY), invited_email: "a@b.co" }] },
    { list_my_accountability_partners: { data: [{ partnership_id: ID, my_role: "protected", status: "pending" }] } },
  );
  const [first] = await partners.listPartners(db, {});
  assert.equal(first!.status, "expired");
  assert.equal("token_hash" in first!, false);
});

// --- Unlocks ---

const unlockRow = (extra: Row = {}) => ({
  id: ID, requester_id: ME, rule_id: ID, device_id: DEVICE, family_id: null, status: "approved",
  approved_at: iso(-60_000), unlock_expires_at: iso(600_000), closed_at: null, ...extra,
});
const policy = (id: string, requestIds: string[], at = iso(-30_000)) => ({
  id, generated_at: at, document: { unlocks: requestIds.map((request_id) => ({ request_id })) },
});

async function stage(sync: Row, policies: Row[], row: Row = {}) {
  const { db } = fakeDb({
    unlock_requests: [unlockRow(row)],
    unlock_decisions: [],
    device_sync_states: [{ device_id: DEVICE, ...sync }],
    enforcement_policies: policies,
  });
  return (await unlocks.getUnlock(db, ME, ID)).enforcement.stage;
}

test("approval is not reported as applied until the device says so", async () => {
  const p = policy("p1", [ID]);
  assert.equal(await stage({}, []), "awaiting_policy");
  assert.equal(await stage({ target_policy_id: "p1" }, [p]), "policy_generated");
  assert.equal(await stage({ target_policy_id: "p1", last_delivered_at: iso(0) }, [p]), "policy_delivered");
  assert.equal(await stage({ target_policy_id: "p1", status: "failed" }, [p]), "device_failed");
  assert.equal(await stage({ target_policy_id: "p1", applied_policy_id: "p1" }, [p]), "applied");
});

test("after expiry the restriction is restored only by a newer policy without the unlock", async () => {
  const ended = { unlock_expires_at: iso(-10_000) };
  const old = policy("p1", [ID], iso(-30_000));
  const restored = policy("p2", [], iso(-5_000));
  assert.equal(await stage({ target_policy_id: "p1", applied_policy_id: "p1" }, [old], ended), "awaiting_restoration");
  // An offline device: the latest policy waits for it, the applied one is still the old one.
  const offline = { target_policy_id: "p2", applied_policy_id: "p1" };
  assert.equal(await stage(offline, [old, restored], ended), "restoration_generated");
  assert.equal(await stage({ ...offline, applied_policy_id: "p2" }, [restored], ended), "restoration_applied");
});

test("another user's request is hidden", async () => {
  const { db } = fakeDb({ unlock_requests: [unlockRow({ requester_id: OTHER })] });
  await assert.rejects(unlocks.getUnlock(db, ME, ID), { code: "NOT_FOUND" });
});

test("create sends no client time or duration; unknown fields are rejected", async () => {
  const { db, calls } = fakeDb(
    { unlock_requests: [unlockRow({ status: "cooling_down", approved_at: null, available_at: iso(30 * 60_000) })] },
    { create_unlock_request: { data: ID } },
  );
  const input = unlocks.createUnlockSchema.parse({ ruleId: ID, deviceId: DEVICE });
  const result = await unlocks.createUnlock(db, ME, input);
  assert.equal(result.canComplete, false);
  assert.deepEqual(Object.keys(calls[0]!.args).filter((k) => /time|at$|minutes/.test(k)), []);
  for (const extra of [{ availableAt: iso(0) }, { windowMinutes: 600 }, { userId: OTHER }]) {
    assert.equal(unlocks.createUnlockSchema.safeParse({ ruleId: ID, deviceId: DEVICE, ...extra }).success, false);
  }
});

test("database refusals map to safe responses", async () => {
  const input = unlocks.createUnlockSchema.parse({ ruleId: ID, deviceId: DEVICE, type: "emergency" });
  for (const code of ["23505", "23514", "55000"]) {
    const { db } = fakeDb({}, { create_unlock_request: dbFail(code) });
    await assert.rejects(unlocks.createUnlock(db, ME, input), { code: "CONFLICT" });
  }
  const { db } = fakeDb({}, { decide_unlock_request: dbFail("42501"), complete_unlock_cooldown: dbFail("55000") });
  await assert.rejects(unlocks.decideUnlock(db, ID, { approve: true }), { code: "AUTHORIZATION_ERROR" });
  await assert.rejects(unlocks.completeCooldown(db, ID), { code: "CONFLICT" });
});

test("lock minutes are required for timed mode only", () => {
  const ok = (p: object) => unlocks.unlockPolicySchema.safeParse(p).success;
  assert.equal(ok({ mode: "timed" }), false);
  assert.equal(ok({ mode: "cooldown", lockMinutes: 5 }), false);
  assert.equal(ok({ mode: "timed", lockMinutes: 5 }), true);
});

// --- Subscriptions ---

const planRow = (code: string, extra: Row = {}) => ({ id: code, code, is_active: true, is_default: false, ...extra });

test("default plan has no price; unconfigured billing shows none", async () => {
  const { db } = fakeDb({
    subscription_plans: [
      planRow("free_individual", { is_default: true, scope_type: "user" }),
      planRow("premium_individual", { scope_type: "user" }),
    ],
  });
  const [free, premium] = await subscriptions.listPlans(db, billing);
  assert.equal(free!.price, null);
  assert.equal(premium!.price?.amountMinor, 9900);
  assert.equal((await subscriptions.listPlans(db, null))[1]!.price, null);
});

test("family subscription is for owner/admin; expiry and over-quota are reported, nothing removed", async () => {
  const quota = { resource: "family_devices", plan_code: null, used: 16, max_allowed: 0, over_quota: true };
  const tables = (role: string) => ({
    family_memberships: [{ family_id: FAMILY, user_id: ME, status: "active", role }],
    subscriptions: [{ id: ID, family_id: FAMILY, plan_id: "family", status: "active", current_period_end: iso(-DAY) }],
    subscription_plans: [planRow("family")],
  });
  const member = fakeDb(tables("member"));
  await assert.rejects(subscriptions.getFamilySubscription(member.db, ME, FAMILY), { code: "AUTHORIZATION_ERROR" });
  await assert.rejects(subscriptions.getFamilySubscription(member.db, OTHER, FAMILY), { code: "NOT_FOUND" });
  const owner = fakeDb(tables("owner"), { get_quota_status: { data: [quota] } });
  const result = await subscriptions.getFamilySubscription(owner.db, ME, FAMILY);
  assert.equal(result.overQuota, true);
  assert.equal(result.subscriptions[0]!.status, "expired");
  assert.equal(result.subscriptions[0]!.entitled, false);
  assert.deepEqual(owner.calls.map((c) => c.fn), ["get_quota_status"]);
});

// --- Razorpay orders and verification ---

const orderInput = { planCode: "premium_individual" as const, idempotencyKey: "purchase-0001" };
const plans = () => ({ subscription_plans: [planRow("premium_individual"), planRow("family")] });

test("order amount, currency and owner come from the server", async () => {
  const { deps, calls, orders } = payDeps(plans(), undefined, { record_payment_order: { data: ID } });
  const result = await payments.createOrder(deps, ME, orderInput);
  assert.equal(result.amountMinor, 9900);
  assert.equal(orders[0]!.amount, 9900);
  assert.equal(calls[0]!.args.p_user_id, ME);
  assert.equal(calls[0]!.args.p_idempotency_key, `${ME}:purchase-0001`);
  assert.equal(payments.createOrderSchema.safeParse({ ...orderInput, amountMinor: 1 }).success, false);
});

test("a repeated idempotency key creates no second order", async () => {
  const { deps, orders } = payDeps({
    ...plans(),
    payment_records: [record({ idempotency_key: `${ME}:purchase-0001` })],
    subscriptions: [{ id: ID, plan_id: "premium_individual", user_id: ME, family_id: null }],
  });
  assert.equal((await payments.createOrder(deps, ME, orderInput)).orderId, "order_1");
  assert.equal(orders.length, 0);
});

test("only a family owner can buy the family plan", async () => {
  const { deps, orders } = payDeps({
    ...plans(),
    family_memberships: [{ family_id: FAMILY, user_id: ME, status: "active", role: "admin" }],
  });
  const input = { planCode: "family" as const, familyId: FAMILY, idempotencyKey: "purchase-0002" };
  await assert.rejects(payments.createOrder(deps, ME, input), { code: "AUTHORIZATION_ERROR" });
  assert.equal(orders.length, 0);
});

test("a valid signature and captured payment activate through the database", async () => {
  const { deps, calls } = payDeps(ownTables());
  await payments.verifyPayment(deps, ME, signed);
  assert.equal(calls[0]!.fn, "record_verified_payment");
  assert.equal(calls[0]!.args.p_period_end, new Date(paidAt * 1000 + 30 * DAY).toISOString());
});

test("renewal extends the running period", async () => {
  const end = iso(10 * DAY);
  const { deps, calls } = payDeps({
    ...ownTables(),
    subscriptions: [{ id: ID, family_id: null, current_period_end: end }],
  });
  await payments.verifyPayment(deps, ME, signed);
  assert.equal(calls[0]!.args.p_period_end, new Date(Date.parse(end) + 30 * DAY).toISOString());
});

test("bad signature, foreign order, wrong amount or currency activate nothing", async () => {
  const cases: [Row | undefined, string, typeof signed, string][] = [
    [undefined, ME, { ...signed, signature: "0".repeat(64) }, "VALIDATION_ERROR"],
    [undefined, OTHER, signed, "NOT_FOUND"],
    [payment({ amount: 100 }), ME, signed, "VALIDATION_ERROR"],
    [payment({ currency: "USD" }), ME, signed, "VALIDATION_ERROR"],
    [payment({ order_id: "order_2" }), ME, signed, "VALIDATION_ERROR"],
  ];
  for (const [pay, user, input, code] of cases) {
    const { deps, calls } = payDeps(ownTables(), pay);
    await assert.rejects(payments.verifyPayment(deps, user, input), { code });
    assert.equal(calls.length, 0);
  }
});

test("authorized is pending; failed is recorded without a paid period", async () => {
  const pending = payDeps(ownTables(), payment({ status: "authorized" }));
  assert.equal((await payments.verifyPayment(pending.deps, ME, signed)).status, "pending");
  assert.equal(pending.calls.length, 0);
  const failed = payDeps(ownTables(), payment({ status: "failed" }));
  await payments.verifyPayment(failed.deps, ME, signed);
  assert.equal(failed.calls[0]!.args.p_status, "failed");
  assert.equal("p_period_end" in failed.calls[0]!.args, false);
});

// --- Webhooks ---

const body = (event: string, pay: Row = payment()) =>
  JSON.stringify({ event, created_at: paidAt + 30, payload: { payment: { entity: pay } } });

async function hook(rawBody: string, reply = "applied", signature = hmac(rawBody, HOOK_SECRET)) {
  const { db, calls } = fakeDb(
    { payment_records: [record()], subscriptions: [{ id: ID }] },
    { process_payment_webhook: { data: reply } },
  );
  const request = { rawBody, signature, eventId: "evt_1" };
  const run = payments.processWebhook(() => db, { secret: HOOK_SECRET, periodDays: () => 30 }, request);
  return { run, calls };
}

test("an unverified or altered webhook touches nothing", async () => {
  const raw = body("payment.captured");
  for (const signature of ["", "f".repeat(64), hmac(`${raw} `, HOOK_SECRET)]) {
    const { run, calls } = await hook(raw, "applied", signature);
    await assert.rejects(run, { code: "VALIDATION_ERROR" });
    assert.equal(calls.length, 0);
  }
  assert.equal(verifyWebhookSignature(raw, hmac(raw, HOOK_SECRET), HOOK_SECRET), true);
});

test("events map to database outcomes; replays return the database's answer", async () => {
  const refunded = payment({ status: "refunded", amount_refunded: 9900 });
  const partial = payment({ amount_refunded: 10 });
  for (const [event, pay, status] of [
    ["payment.captured", payment(), "captured"],
    ["order.paid", payment(), "captured"],
    ["payment.failed", payment({ status: "failed" }), "failed"],
    ["refund.processed", refunded, "refunded"],
    ["refund.processed", partial, undefined],
    ["payment.authorized", payment({ status: "authorized" }), undefined],
  ] as const) {
    const { run, calls } = await hook(body(event, pay));
    await run;
    assert.equal(calls[0]!.args.p_status, status, event);
    assert.equal(calls[0]!.args.p_event_id, "evt_1");
  }
  for (const reply of ["duplicate", "ignored"]) {
    assert.deepEqual(await (await hook(body("payment.captured"), reply)).run, { result: reply });
  }
});

test("an unknown order asks Razorpay to retry", async () => {
  await assert.rejects((await hook(body("payment.captured"), "unknown_order")).run, { code: "SERVICE_UNAVAILABLE" });
});

// --- Client and configuration ---

test("provider errors and missing configuration reveal nothing", async () => {
  const failing = createRazorpay(
    { keyId: "rzp_test_abc", keySecret: KEY_SECRET },
    async () => new Response('{"error":{"description":"secret detail"}}', { status: 401 }),
  );
  await assert.rejects(failing.fetchPayment("pay_1"), { code: "SERVICE_UNAVAILABLE", message: /unavailable/ });
  assert.throws(() => billingConfig({}), { code: "SERVICE_UNAVAILABLE" });
  assert.equal(billingConfig({ SUBSCRIPTION_PERIOD_DAYS: "30", PLAN_PRICE_FAMILY_MINOR: "" }).prices.family, undefined);
});

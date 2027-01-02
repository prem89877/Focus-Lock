import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { afterEach, test } from "node:test";

import { breadcrumbs, NAV } from "../src/config/navigation.ts";
import {
  currentSubscription,
  formatAmount,
  overLimitAfter,
  paymentStatus,
  planLimits,
  priceLabel,
  subscriptionStatus,
} from "../src/features/app/billing-status.ts";
import { runCheckout, type CheckoutDeps, type CheckoutResult } from "../src/features/app/checkout-flow.ts";
import {
  cancelRenewal,
  createOrder,
  getFamilyBilling,
  getPayment,
  updateProfile,
  verifyPayment,
  type Subscription,
} from "../src/services/billing.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const paid: CheckoutResult = { kind: "paid", paymentId: "pay_1", signature: "sig" };

/** Fake dependencies only: no Razorpay script, order or payment is real. */
function deps(over: { result?: CheckoutResult; order?: string; server?: string; verify?: () => Promise<{ status: string }> } = {}) {
  const log: string[] = [];
  const value: CheckoutDeps = {
    load: async () => void log.push("load"),
    createOrder: async (body) => {
      log.push(`order ${body.planCode} ${body.idempotencyKey}`);
      return { orderId: "order_1", amountMinor: 100, currency: "INR", status: over.order ?? "created", keyId: "rzp_test_x" };
    },
    open: async () => {
      log.push("open");
      return over.result ?? paid;
    },
    verify: over.verify ?? (async () => ({ status: "captured" })),
    getPayment: async () => ({
      orderId: "order_1", status: over.server ?? "created", amountMinor: 100, currency: "INR",
      subscriptionId: "s", periodStart: null, periodEnd: null, createdAt: "2027-01-02T00:00:00Z",
    }),
    keys: { get: () => "key-12345678", clear: () => void log.push("clear") },
    remember: (orderId) => void log.push(`remember ${orderId}`),
  };
  return { value, log };
}
const buy = { planCode: "premium_individual" } as const;

test("checkout succeeds only through server verification", async () => {
  const run = deps();
  assert.equal((await runCheckout(run.value, buy)).status, "captured");
  assert.deepEqual(run.log, ["load", "order premium_individual key-12345678", "remember order_1", "open", "clear"]);
});

test("pending and failed verification never claim success, and keep the order key", async () => {
  const pending = deps({ verify: async () => ({ status: "pending" }) });
  assert.equal((await runCheckout(pending.value, buy)).status, "pending");
  const broken = deps({ verify: async () => { throw new Error("Payment verification failed"); } });
  const outcome = await runCheckout(broken.value, buy);
  assert.equal(outcome.status, "created");
  assert.match(outcome.note, /verification failed/);
  assert.ok(!pending.log.includes("clear") && !broken.log.includes("clear"));
});

test("closing the window asks the server instead of assuming failure", async () => {
  const closed = deps({ result: { kind: "dismissed", failure: null }, server: "captured" });
  assert.equal((await runCheckout(closed.value, buy)).status, "captured");
  const failed = deps({ result: { kind: "dismissed", failure: "Card declined." } });
  assert.match((await runCheckout(failed.value, buy)).note, /Card declined/);
});

test("a settled order is never opened again, and a blocked script creates no order", async () => {
  const settled = deps({ order: "captured" });
  await runCheckout(settled.value, buy);
  assert.ok(!settled.log.includes("open"));
  const blocked = deps();
  blocked.value.load = async () => { throw new Error("blocked"); };
  await assert.rejects(runCheckout(blocked.value, buy));
  assert.deepEqual(blocked.log, []);
});

test("plans show backend limits and prices only", () => {
  assert.deepEqual(planLimits({ limits: { personalRules: null, personalDevices: 5 } }).map((l) => l.value), ["Unlimited", "5"]);
  assert.equal(priceLabel({ isDefault: false, price: null }), "Pricing is currently unavailable");
  assert.equal(priceLabel({ isDefault: true, price: null }), "No charge");
  assert.match(formatAmount(19900, "INR"), /199\.00/);
});

test("statuses and downgrade warnings", () => {
  assert.equal(paymentStatus("created").tone, "warn");
  assert.equal(paymentStatus("captured").final, true);
  assert.equal(subscriptionStatus("pending").tone, "idle");
  const usage = [{ resource: "personal_devices", plan: "premium_individual", used: 4, limit: 5, overQuota: false, canAdd: true }];
  assert.deepEqual(overLimitAfter(usage, { limits: { personalDevices: 2 } }).map((x) => [x.used, x.limit]), [[4, 2]]);
  const sub = (subscriptionId: string, entitled: boolean) => ({ subscriptionId, entitled, currentPeriodEnd: null }) as Subscription;
  assert.equal(currentSubscription([sub("a", false), sub("b", true)])?.subscriptionId, "b");
  assert.equal(currentSubscription([]), null);
});

test("billing calls use the existing routes and payloads", async () => {
  const calls: string[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push(`${init.method} ${url} ${init.body ?? ""}`.trim());
    return new Response(JSON.stringify({ success: true, data: {}, message: "ok" }));
  }) as typeof fetch;
  await getFamilyBilling("f");
  await cancelRenewal("s");
  await createOrder({ planCode: "family", familyId: "f", idempotencyKey: "abcdefgh" });
  await verifyPayment({ orderId: "o", paymentId: "p", signature: "x" });
  await getPayment("o");
  await updateProfile({ displayName: null });
  assert.deepEqual(calls, [
    "GET /api/families/f/subscription",
    "POST /api/subscriptions/s/cancel",
    'POST /api/payments/orders {"planCode":"family","familyId":"f","idempotencyKey":"abcdefgh"}',
    'POST /api/payments/verify {"orderId":"o","paymentId":"p","signature":"x"}',
    "GET /api/payments/o",
    'PATCH /api/profile {"displayName":null}',
  ]);
});

test("new browser code holds no server secrets", () => {
  for (const dir of ["src/features/subscriptions", "src/features/settings"]) {
    for (const file of readdirSync(dir)) {
      assert.doesNotMatch(readFileSync(`${dir}/${file}`, "utf8"), /KEY_SECRET|WEBHOOK_SECRET|SERVICE_ROLE|process\.env/);
    }
  }
});

test("navigation covers the new sections", () => {
  assert.equal(NAV.find((n) => n.slug === "settings")?.ready, true);
  assert.equal(NAV.find((n) => n.slug === "activity")?.ready, false);
  assert.equal(breadcrumbs("/dashboard/subscriptions/payments").at(-1)!.label, "Payments");
});

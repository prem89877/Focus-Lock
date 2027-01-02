import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";

import { AppError } from "../../lib/errors/app-error.ts";
import { dbError, unwrap } from "../../lib/errors/db-error.ts";
import type { Db } from "../../lib/supabase/types.ts";
import { uuid } from "../../lib/validation/parse.ts";
import { requireRole } from "../families/service.ts";
import type { BillingConfig } from "./config.ts";
import { paymentSchema, verifyCheckoutSignature, verifyWebhookSignature, type Razorpay } from "./razorpay.ts";

// `db` acts as the signed-in user (RLS applies). `admin` is the service role, needed for the
// service_role-only billing functions, and is used only after the user has been authorized.

const DAY = 86_400_000;
/** The database refuses a paid period ending more than 400 days after the payment. */
const MAX_AHEAD_DAYS = 400;

const providerId = z.string().regex(/^[A-Za-z0-9_]{1,100}$/);

export const createOrderSchema = z.strictObject({
  planCode: z.enum(["premium_individual", "family"]),
  familyId: uuid.optional(),
  idempotencyKey: z.string().regex(/^[A-Za-z0-9_-]{8,100}$/),
});
export const verifyPaymentSchema = z.strictObject({
  orderId: providerId,
  paymentId: providerId,
  signature: z.string().regex(/^[0-9a-f]{64}$/),
});

const PAYMENT_COLUMNS =
  "id, subscription_id, provider_order_id, provider_payment_id, amount_minor, currency, status, period_start, period_end, created_at";

/** RLS and the filter limit this to the payer, so another user's order looks absent. */
async function loadOwnPayment(db: Db, userId: string, orderId: string) {
  const row = unwrap(
    await db
      .from("payment_records")
      .select(PAYMENT_COLUMNS)
      .eq("provider_order_id", orderId)
      .eq("payer_user_id", userId)
      .maybeSingle(),
  );
  if (!row) throw new AppError("NOT_FOUND", "Payment not found");
  return row;
}

export async function getPayment(db: Db, userId: string, orderId: string) {
  const row = await loadOwnPayment(db, userId, parseOrderId(orderId));
  return {
    orderId: row.provider_order_id,
    status: row.status,
    amountMinor: row.amount_minor,
    currency: row.currency,
    subscriptionId: row.subscription_id,
    periodStart: row.period_start,
    periodEnd: row.period_end,
    createdAt: row.created_at,
  };
}

function parseOrderId(value: string): string {
  if (!providerId.safeParse(value).success) throw new AppError("NOT_FOUND", "Payment not found");
  return value;
}

/** Order previously created with the same key, checked against the same plan and owner. */
async function findByKey(admin: Db, key: string, planId: string, userId: string | null, familyId: string | null) {
  const record = unwrap(
    await admin
      .from("payment_records")
      .select("subscription_id, provider_order_id, amount_minor, currency, status")
      .eq("idempotency_key", key)
      .maybeSingle(),
  );
  if (!record) return null;
  const owner = unwrap(
    await admin
      .from("subscriptions")
      .select("plan_id, user_id, family_id")
      .eq("id", record.subscription_id)
      .maybeSingle(),
  );
  if (!owner || owner.plan_id !== planId || owner.user_id !== userId || owner.family_id !== familyId) {
    throw new AppError("CONFLICT", "This idempotency key was used for a different purchase");
  }
  return record;
}

type Deps = { db: Db; admin: () => Db; razorpay: Razorpay; billing: BillingConfig };

/** Price, currency and owner are decided here; nothing of that is taken from the request. */
export async function createOrder(deps: Deps, userId: string, input: z.infer<typeof createOrderSchema>) {
  const { db, razorpay, billing } = deps;
  const isFamily = input.planCode === "family";
  if (isFamily !== (input.familyId !== undefined)) {
    throw new AppError("VALIDATION_ERROR", "familyId is required for the family plan only");
  }
  if (input.familyId) await requireRole(db, userId, input.familyId, ["owner"]);
  const familyId = input.familyId ?? null;
  const ownerId = isFamily ? null : userId;

  const plan = unwrap(
    await db
      .from("subscription_plans")
      .select("id, is_default")
      .eq("code", input.planCode)
      .eq("is_active", true)
      .maybeSingle(),
  );
  if (!plan || plan.is_default) throw new AppError("VALIDATION_ERROR", "This plan cannot be purchased");
  const amount = billing.prices[input.planCode];
  if (!amount) throw new AppError("SERVICE_UNAVAILABLE", "This plan is not on sale");

  const admin = deps.admin();
  const key = `${userId}:${input.idempotencyKey}`;
  const reply = (r: { provider_order_id: string; amount_minor: number; currency: string; status: string }) => ({
    orderId: r.provider_order_id,
    amountMinor: r.amount_minor,
    currency: r.currency,
    status: r.status,
    keyId: razorpay.keyId,
  });
  const existing = await findByKey(admin, key, plan.id, ownerId, familyId);
  if (existing) return reply(existing);

  const current = unwrap(
    await db
      .from("subscriptions")
      .select("current_period_end")
      .eq("plan_id", plan.id)
      .eq(isFamily ? "family_id" : "user_id", familyId ?? userId)
      .maybeSingle(),
  );
  const end = current?.current_period_end ? Date.parse(current.current_period_end) : 0;
  if (end > Date.now() + (MAX_AHEAD_DAYS - billing.periodDays) * DAY) {
    throw new AppError("CONFLICT", "This subscription is already paid too far ahead");
  }

  const order = await razorpay.createOrder({
    amount,
    currency: billing.currency,
    receipt: `fl_${randomBytes(16).toString("hex")}`,
  });
  if (order.amount !== amount || order.currency !== billing.currency) {
    throw new AppError("SERVICE_UNAVAILABLE", "The payment provider returned an unexpected order");
  }
  const recorded = await admin.rpc("record_payment_order", {
    p_plan_code: input.planCode,
    // The generated types omit SQL nullability.
    p_user_id: ownerId as string,
    p_family_id: familyId as string,
    p_payer_user_id: userId,
    p_order_id: order.id,
    p_amount_minor: amount,
    p_currency: billing.currency,
    p_idempotency_key: key,
  });
  if (recorded.error) {
    // A concurrent request with the same key won; its order is the one to pay.
    if (recorded.error.code === "23505") {
      const winner = await findByKey(admin, key, plan.id, ownerId, familyId);
      if (winner) return reply(winner);
    }
    throw dbError(recorded.error);
  }
  return reply({ provider_order_id: order.id, amount_minor: amount, currency: billing.currency, status: "created" });
}

/** A renewal adds to the running period, so paying early loses no time. */
async function periodEnd(admin: Db, subscriptionId: string, paidAt: number, days: number): Promise<string> {
  const sub = unwrap(
    await admin.from("subscriptions").select("current_period_end").eq("id", subscriptionId).maybeSingle(),
  );
  const running = sub?.current_period_end ? Date.parse(sub.current_period_end) : 0;
  const end = Math.min(Math.max(paidAt, running) + days * DAY, paidAt + MAX_AHEAD_DAYS * DAY);
  return new Date(end).toISOString();
}

/** A browser success callback is not proof: signature, then the provider's own payment state. */
export async function verifyPayment(deps: Deps, userId: string, input: z.infer<typeof verifyPaymentSchema>) {
  const { db, razorpay, billing } = deps;
  const { orderId, paymentId, signature } = input;
  if (!verifyCheckoutSignature(orderId, paymentId, signature, razorpay.keySecret)) {
    throw new AppError("VALIDATION_ERROR", "Payment verification failed");
  }
  const record = await loadOwnPayment(db, userId, orderId);
  const sub = unwrap(
    await db.from("subscriptions").select("family_id").eq("id", record.subscription_id).maybeSingle(),
  );
  // A former family owner can no longer see the subscription and cannot activate it here.
  if (!sub) throw new AppError("NOT_FOUND", "Payment not found");
  if (sub.family_id) await requireRole(db, userId, sub.family_id, ["owner"]);
  if (record.status === "captured" || record.status === "refunded") return { status: record.status };

  const payment = await razorpay.fetchPayment(paymentId);
  if (
    payment.id !== paymentId ||
    payment.order_id !== orderId ||
    payment.amount !== record.amount_minor ||
    payment.currency !== record.currency
  ) {
    throw new AppError("VALIDATION_ERROR", "Payment verification failed");
  }
  // "authorized" is not money received; the webhook completes it after capture.
  if (payment.status !== "captured" && payment.status !== "failed") return { status: "pending" };

  const admin = deps.admin();
  const paidAt = payment.created_at * 1000;
  unwrap(
    await admin.rpc("record_verified_payment", {
      p_order_id: orderId,
      p_payment_id: paymentId,
      p_status: payment.status,
      p_amount_minor: payment.amount,
      p_currency: payment.currency,
      p_event_at: new Date(paidAt).toISOString(),
      ...(payment.status === "captured" && {
        p_period_end: await periodEnd(admin, record.subscription_id, paidAt, billing.periodDays),
      }),
    }),
  );
  return { status: (await loadOwnPayment(db, userId, orderId)).status };
}

const webhookBody = z.object({
  event: z.string().min(1).max(100),
  created_at: z.number().int().positive(),
  payload: z.object({ payment: z.object({ entity: paymentSchema }).optional() }).default({}),
});

type Payment = z.infer<typeof paymentSchema>;

/** Null means the event changes nothing; it is still recorded. */
function outcome(event: string, payment: Payment | undefined): "captured" | "failed" | "refunded" | null {
  if (!payment?.order_id) return null;
  if ((event === "payment.captured" || event === "order.paid") && payment.status !== "failed") return "captured";
  if (event === "payment.failed") return "failed";
  // Only a full refund removes the paid period.
  if (event === "refund.processed" && (payment.amount_refunded ?? 0) >= payment.amount) return "refunded";
  return null;
}

export async function processWebhook(
  admin: () => Db,
  config: { secret: string; periodDays: () => number },
  request: { rawBody: string; signature: string | null; eventId: string | null },
) {
  const { rawBody, signature, eventId } = request;
  // Nothing unverified is parsed or stored.
  if (!signature || !verifyWebhookSignature(rawBody, signature, config.secret)) {
    throw new AppError("VALIDATION_ERROR", "Invalid signature");
  }
  let json: unknown;
  try {
    json = JSON.parse(rawBody);
  } catch {
    json = null;
  }
  const parsed = webhookBody.safeParse(json);
  if (!parsed.success || !eventId || !/^[A-Za-z0-9_-]{1,200}$/.test(eventId)) {
    throw new AppError("VALIDATION_ERROR", "Invalid event");
  }
  const { event, created_at, payload } = parsed.data;
  const payment = payload.payment?.entity;
  const status = outcome(event, payment);
  // A refund happens later than the payment it refunds.
  const eventAt = (status === "captured" || status === "failed" ? payment!.created_at : created_at) * 1000;

  const db = admin();
  let end: string | undefined;
  if (status === "captured") {
    const record = unwrap(
      await db
        .from("payment_records")
        .select("subscription_id")
        .eq("provider_order_id", payment!.order_id!)
        .maybeSingle(),
    );
    const days = config.periodDays();
    end = record
      ? await periodEnd(db, record.subscription_id, eventAt, days)
      : new Date(eventAt + days * DAY).toISOString();
  }
  // Event insert and payment change commit together; duplicates and older states are ignored.
  const result = unwrap(
    await db.rpc("process_payment_webhook", {
      p_event_id: eventId,
      p_event_type: event,
      p_payload_sha256: `\\x${createHash("sha256").update(rawBody, "utf8").digest("hex")}`,
      p_signature_verified: true,
      p_event_at: new Date(eventAt).toISOString(),
      p_order_id: payment?.order_id ?? undefined,
      p_payment_id: payment?.id,
      p_status: status ?? undefined,
      p_amount_minor: payment?.amount,
      p_currency: payment?.currency,
      p_period_end: end,
    }),
  ) as string;
  if (result === "unknown_order" || result === "amount_mismatch") console.error("Webhook not applied:", result);
  // The order may not be recorded yet: ask Razorpay to retry.
  if (result === "unknown_order") throw new AppError("SERVICE_UNAVAILABLE", "Event not applied, retry later");
  return { result };
}

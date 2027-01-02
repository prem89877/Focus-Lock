// Order -> Razorpay Checkout -> server verification. The result shown is always the server's.
import type { CheckoutProof, Order, PaidPlanCode, Payment } from "../../services/billing.ts";

export type CheckoutResult =
  | { kind: "paid"; paymentId: string; signature: string }
  | { kind: "dismissed"; failure: string | null };

export type CheckoutDeps = {
  load: () => Promise<void>;
  createOrder: (body: { planCode: PaidPlanCode; familyId?: string; idempotencyKey: string }) => Promise<Order>;
  open: (order: Order) => Promise<CheckoutResult>;
  verify: (proof: CheckoutProof) => Promise<{ status: string }>;
  getPayment: (orderId: string) => Promise<Payment>;
  /** One key per plan and owner, so a retry reuses the same order. */
  keys: { get: () => string; clear: () => void };
  remember: (orderId: string) => void;
};

export type Outcome = { orderId: string; status: string; note: string };

const NOTES: Record<string, string> = {
  captured: "Payment verified by the server. Your subscription has been refreshed.",
  refunded: "This payment was refunded.",
  failed: "The payment failed. No plan was activated by it.",
};
const WAITING =
  "Not confirmed yet. If money was debited, the status updates after Razorpay confirms it. Check the status before paying again.";

export async function runCheckout(
  deps: CheckoutDeps,
  purchase: { planCode: PaidPlanCode; familyId?: string },
): Promise<Outcome> {
  // Load first, so a blocked script does not leave an unused order behind.
  await deps.load();
  const order = await deps.createOrder({ ...purchase, idempotencyKey: deps.keys.get() });
  deps.remember(order.orderId);

  const finish = (status: string, note?: string): Outcome => {
    if (status === "captured" || status === "refunded") deps.keys.clear();
    return { orderId: order.orderId, status, note: note ?? NOTES[status] ?? WAITING };
  };
  const ask = async (note?: string) => {
    try {
      return finish((await deps.getPayment(order.orderId)).status, note);
    } catch {
      return finish("pending");
    }
  };

  if (order.status === "captured" || order.status === "refunded") {
    return finish(order.status, "An earlier order for this plan was already settled. Nothing new was charged now.");
  }

  const result = await deps.open(order);
  if (result.kind === "dismissed") {
    const outcome = await ask();
    return result.failure && outcome.status !== "captured" ? { ...outcome, note: `${result.failure} ${WAITING}` } : outcome;
  }
  try {
    const { status } = await deps.verify({
      orderId: order.orderId,
      paymentId: result.paymentId,
      signature: result.signature,
    });
    return finish(status);
  } catch (error) {
    const reason = error instanceof Error ? error.message : "Verification failed.";
    const outcome = await ask();
    return outcome.status === "captured" ? outcome : { ...outcome, note: `${reason} ${WAITING}` };
  }
}

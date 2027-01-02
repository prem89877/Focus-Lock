// Browser side of Razorpay Checkout. Only the public key id and order from our server are used.
import { ApiError } from "../../services/api-client.ts";
import type { Order } from "../../services/billing.ts";
import type { CheckoutResult } from "../app/checkout-flow.ts";

const SCRIPT = "https://checkout.razorpay.com/v1/checkout.js";

type Success = { razorpay_payment_id: string; razorpay_signature: string };
type Instance = {
  open: () => void;
  on: (event: "payment.failed", handler: (response: { error?: { description?: string } }) => void) => void;
};
declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => Instance;
  }
}

const unavailable = () =>
  new ApiError("CHECKOUT", "Razorpay Checkout could not be loaded. Check your connection or content blocker.", 0);

export function loadCheckout(): Promise<void> {
  if (window.Razorpay) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    const fail = () => {
      clearTimeout(timer);
      script.remove();
      reject(unavailable());
    };
    const timer = setTimeout(fail, 15_000);
    script.src = SCRIPT;
    script.onload = () => {
      clearTimeout(timer);
      if (window.Razorpay) resolve();
      else fail();
    };
    script.onerror = fail;
    document.head.append(script);
  });
}

export function openCheckout(order: Order, details: { description: string; email: string }): Promise<CheckoutResult> {
  const Razorpay = window.Razorpay;
  if (!Razorpay) return Promise.reject(unavailable());
  return new Promise((resolve) => {
    let failure: string | null = null;
    const checkout = new Razorpay({
      key: order.keyId,
      order_id: order.orderId,
      amount: order.amountMinor,
      currency: order.currency,
      name: "FocusLock",
      description: details.description,
      prefill: { email: details.email },
      handler: (r: Success) => resolve({ kind: "paid", paymentId: r.razorpay_payment_id, signature: r.razorpay_signature }),
      modal: { ondismiss: () => resolve({ kind: "dismissed", failure }) },
    });
    // The window stays open for another attempt, so the result is settled on close or success.
    checkout.on("payment.failed", (r) => {
      failure = r.error?.description ?? "The payment attempt failed.";
    });
    checkout.open();
  });
}

// Only references are kept in the browser. Status and amounts are always read from the server.
export type OrderRef = { orderId: string; plan: string; at: string };
const memory = new Map<string, string>();

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return memory.get(key) ?? null;
  }
}
function write(key: string, value: string | null) {
  if (value === null) memory.delete(key);
  else memory.set(key, value);
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {}
}

export function orderKeys(scope: string) {
  const key = `focuslock-order-key:${scope}`;
  return {
    get: () => {
      const saved = read(key);
      if (saved) return saved;
      const created = crypto.randomUUID();
      write(key, created);
      return created;
    },
    clear: () => write(key, null),
  };
}

export function savedOrders(userId: string): OrderRef[] {
  try {
    const value: unknown = JSON.parse(read(`focuslock-orders:${userId}`) ?? "[]");
    return Array.isArray(value) ? (value as OrderRef[]).filter((o) => typeof o?.orderId === "string") : [];
  } catch {
    return [];
  }
}

export function saveOrder(userId: string, ref: OrderRef) {
  const others = savedOrders(userId).filter((o) => o.orderId !== ref.orderId);
  write(`focuslock-orders:${userId}`, JSON.stringify([ref, ...others].slice(0, 10)));
}

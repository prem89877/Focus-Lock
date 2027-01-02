import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";

import { AppError } from "../../lib/errors/app-error.ts";
import type { RazorpayKeys } from "./config.ts";

// Minimal client for the two Razorpay REST endpoints used here (Orders and Payments).

const API = "https://api.razorpay.com/v1";

const orderSchema = z.object({ id: z.string().min(1).max(100), amount: z.number(), currency: z.string() });
export const paymentSchema = z.object({
  id: z.string().min(1).max(100),
  order_id: z.string().max(100).nullish(),
  amount: z.number().int(),
  amount_refunded: z.number().int().nullish(),
  currency: z.string(),
  status: z.string(),
  created_at: z.number().int().positive(),
});

const down = () => new AppError("SERVICE_UNAVAILABLE", "The payment provider is unavailable");

export function createRazorpay(keys: RazorpayKeys, fetchFn: typeof fetch = fetch) {
  const authorization = `Basic ${Buffer.from(`${keys.keyId}:${keys.keySecret}`).toString("base64")}`;

  async function call<T extends z.ZodType>(schema: T, path: string, body?: object): Promise<z.infer<T>> {
    let json: unknown;
    try {
      const response = await fetchFn(`${API}${path}`, {
        method: body ? "POST" : "GET",
        headers: { authorization, ...(body && { "content-type": "application/json" }) },
        ...(body && { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(10_000),
        cache: "no-store",
      });
      if (!response.ok) {
        // Status only: provider messages may carry payment data.
        console.error("Razorpay request failed:", response.status);
        throw down();
      }
      json = await response.json();
    } catch (error) {
      throw error instanceof AppError ? error : down();
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) throw down();
    return parsed.data;
  }

  return {
    keyId: keys.keyId,
    keySecret: keys.keySecret,
    createOrder: (order: { amount: number; currency: string; receipt: string }) =>
      call(orderSchema, "/orders", order),
    fetchPayment: (paymentId: string) => call(paymentSchema, `/payments/${encodeURIComponent(paymentId)}`),
  };
}

export type Razorpay = ReturnType<typeof createRazorpay>;

function hmacMatches(message: string, signature: string, secret: string): boolean {
  const expected = Buffer.from(createHmac("sha256", secret).update(message, "utf8").digest("hex"));
  const given = Buffer.from(signature);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** Checkout: HMAC-SHA256 of "order_id|payment_id" with the key secret. */
export const verifyCheckoutSignature = (orderId: string, paymentId: string, signature: string, secret: string) =>
  hmacMatches(`${orderId}|${paymentId}`, signature, secret);

/** Webhook: HMAC-SHA256 of the raw body with the webhook secret. */
export const verifyWebhookSignature = (rawBody: string, signature: string, secret: string) =>
  hmacMatches(rawBody, signature, secret);

import { z } from "zod";

import { AppError } from "../../lib/errors/app-error.ts";

// Server-only configuration, read lazily. Prices are not stored in the database and have no default.

type Source = Record<string, string | undefined>;

const price = z.coerce.number().int().min(100).max(100_000_000).optional();

const billingSchema = z.object({
  RAZORPAY_CURRENCY: z.string().regex(/^[A-Z]{3}$/).default("INR"),
  SUBSCRIPTION_PERIOD_DAYS: z.coerce.number().int().min(1).max(366),
  PLAN_PRICE_PREMIUM_INDIVIDUAL_MINOR: price,
  PLAN_PRICE_FAMILY_MINOR: price,
});
const keysSchema = z.object({
  RAZORPAY_KEY_ID: z.string().regex(/^rzp_(test|live)_[A-Za-z0-9]+$/),
  RAZORPAY_KEY_SECRET: z.string().min(10),
});
const webhookSchema = z.object({ RAZORPAY_WEBHOOK_SECRET: z.string().min(16) });

export type BillingConfig = {
  currency: string;
  periodDays: number;
  prices: Record<string, number | undefined>;
};
export type RazorpayKeys = { keyId: string; keySecret: string };

const unavailable = () => new AppError("SERVICE_UNAVAILABLE", "Payments are not configured");

/** Empty values count as unset. */
function read<T extends z.ZodType>(schema: T, source: Source): z.infer<T> {
  const result = schema.safeParse(Object.fromEntries(Object.entries(source).filter(([, v]) => v !== "")));
  if (result.success) return result.data;
  // Variable names only, never values.
  console.error("Invalid payment configuration:", result.error.issues.map((i) => i.path.join(".")).join(", "));
  throw unavailable();
}

export function billingConfig(source: Source = process.env): BillingConfig {
  const env = read(billingSchema, source);
  return {
    currency: env.RAZORPAY_CURRENCY,
    periodDays: env.SUBSCRIPTION_PERIOD_DAYS,
    prices: {
      premium_individual: env.PLAN_PRICE_PREMIUM_INDIVIDUAL_MINOR,
      family: env.PLAN_PRICE_FAMILY_MINOR,
    },
  };
}

export function razorpayKeys(source: Source = process.env): RazorpayKeys {
  const env = read(keysSchema, source);
  return { keyId: env.RAZORPAY_KEY_ID, keySecret: env.RAZORPAY_KEY_SECRET };
}

export function webhookSecret(source: Source = process.env): string {
  return read(webhookSchema, source).RAZORPAY_WEBHOOK_SECRET;
}

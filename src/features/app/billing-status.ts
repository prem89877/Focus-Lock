// Display logic only. Prices, limits, eligibility and payment states come from the backend.
import type { Plan, Price, Subscription } from "../../services/billing.ts";
import type { Quota } from "../../services/focus.ts";
import type { Tone } from "./status.ts";

const LIMIT_LABELS: Record<string, string> = {
  personalDevices: "Active personal devices",
  personalRules: "Active personal blocking rules",
  familyMembers: "Active family members, including the owner",
  familyDevices: "Active family-managed devices",
  familyRules: "Family blocking rules",
};

export const planLimits = (plan: Pick<Plan, "limits">) =>
  Object.entries(plan.limits).map(([key, value]) => ({
    label: LIMIT_LABELS[key] ?? key,
    value: value === null ? "Unlimited" : String(value),
  }));

export function formatAmount(amountMinor: number, currency: string): string {
  const format = new Intl.NumberFormat("en-IN", { style: "currency", currency });
  const digits = format.resolvedOptions().maximumFractionDigits ?? 2;
  return format.format(amountMinor / 10 ** digits);
}

export function priceLabel(plan: { isDefault: boolean; price: Price | null }): string {
  if (plan.isDefault) return "No charge";
  if (!plan.price) return "Pricing is currently unavailable";
  const { amountMinor, currency, periodDays } = plan.price;
  return `${formatAmount(amountMinor, currency)} for ${periodDays} days`;
}

export const planName = (plans: Pick<Plan, "code" | "name">[], code: string | null) =>
  code === null ? "No active plan" : (plans.find((p) => p.code === code)?.name ?? code);

const SUBSCRIPTION_STATUS: Record<string, [string, Tone]> = {
  pending: ["Payment not completed", "idle"],
  active: ["Active", "ok"],
  past_due: ["Active, a later payment failed", "warn"],
  cancelled: ["Cancelled, access until period end", "idle"],
  expired: ["Expired", "bad"],
};

export function subscriptionStatus(status: string): { label: string; tone: Tone } {
  const [label, tone] = SUBSCRIPTION_STATUS[status] ?? [status.replace(/_/g, " "), "idle"];
  return { label, tone };
}

const PAYMENT_STATUS: Record<string, [string, Tone]> = {
  created: ["Not confirmed yet", "warn"],
  pending: ["Awaiting confirmation", "warn"],
  captured: ["Verified", "ok"],
  failed: ["Failed", "bad"],
  refunded: ["Refunded", "idle"],
};

export function paymentStatus(status: string): { label: string; tone: Tone; final: boolean } {
  const [label, tone] = PAYMENT_STATUS[status] ?? [status.replace(/_/g, " "), "idle"];
  // A failed order can still be paid by a later attempt, but nothing more is awaited for it.
  return { label, tone, final: status === "captured" || status === "refunded" || status === "failed" };
}

/** The subscription that currently grants the plan, else the most recent paid or attempted one. */
export function currentSubscription(items: Subscription[]): Subscription | null {
  const end = (s: Subscription) => (s.currentPeriodEnd ? Date.parse(s.currentPeriodEnd) : 0);
  const sorted = [...items].sort((a, b) => Number(b.entitled) - Number(a.entitled) || end(b) - end(a));
  return sorted[0] ?? null;
}

const RESOURCE_LIMIT: Record<string, string> = {
  personal_devices: "personalDevices",
  personal_rules: "personalRules",
};

/** Which personal resources would exceed a target plan. Only informs; nothing is ever removed. */
export function overLimitAfter(usage: Quota[], target: Pick<Plan, "limits">) {
  return usage.flatMap((q) => {
    const key = RESOURCE_LIMIT[q.resource];
    const limit = key ? target.limits[key] : undefined;
    return key && typeof limit === "number" && q.used > limit
      ? [{ label: LIMIT_LABELS[key]!, used: q.used, limit }]
      : [];
  });
}

const PROVIDERS: Record<string, string> = { email: "Email and password", google: "Google" };
export const providerLabel = (provider: string) => PROVIDERS[provider] ?? provider;

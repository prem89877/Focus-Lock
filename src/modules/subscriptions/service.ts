import { unwrap } from "../../lib/errors/db-error.ts";
import type { Db } from "../../lib/supabase/types.ts";
import { MANAGERS, requireRole } from "../families/service.ts";
import type { BillingConfig } from "../payments/config.ts";
import { getQuota } from "../quota/service.ts";

// Plan limits and entitlement come from the database. Quotas are enforced by the 0026 triggers;
// nothing here counts resources or removes them.

const PLAN_COLUMNS =
  "id, code, name, scope_type, is_default, max_personal_devices, max_personal_rules, max_family_members, max_family_devices, max_family_rules";
const SUBSCRIPTION_COLUMNS =
  "id, plan_id, status, current_period_start, current_period_end, cancel_requested_at, last_failure_at";
const ENTITLING = ["active", "past_due", "cancelled"];

/** Limits of null mean unlimited. A price is null until the server is configured to sell the plan. */
export async function listPlans(db: Db, billing: BillingConfig | null) {
  const rows =
    unwrap(await db.from("subscription_plans").select(PLAN_COLUMNS).eq("is_active", true).order("code")) ?? [];
  return rows.map((p) => {
    const amount = p.is_default ? null : (billing?.prices[p.code] ?? null);
    return {
      code: p.code,
      name: p.name,
      scope: p.scope_type,
      isDefault: p.is_default,
      limits:
        p.scope_type === "user"
          ? { personalDevices: p.max_personal_devices, personalRules: p.max_personal_rules }
          : {
              familyMembers: p.max_family_members,
              familyDevices: p.max_family_devices,
              familyRules: p.max_family_rules,
            },
      price:
        amount && billing
          ? { amountMinor: amount, currency: billing.currency, periodDays: billing.periodDays }
          : null,
    };
  });
}

async function describe(db: Db, column: "user_id" | "family_id", ownerId: string) {
  const rows =
    unwrap(await db.from("subscriptions").select(SUBSCRIPTION_COLUMNS).eq(column, ownerId)) ?? [];
  const plans = unwrap(await db.from("subscription_plans").select("id, code")) ?? [];
  const codes = new Map(plans.map((p) => [p.id, p.code]));
  const now = Date.now();
  return rows.map((s) => {
    const running = !!s.current_period_end && Date.parse(s.current_period_end) > now;
    const entitled = running && ENTITLING.includes(s.status);
    return {
      subscriptionId: s.id,
      plan: codes.get(s.plan_id) ?? null,
      // The label job may lag; entitlement ends at the period end regardless.
      status: ENTITLING.includes(s.status) && !running ? "expired" : s.status,
      entitled,
      currentPeriodStart: s.current_period_start,
      currentPeriodEnd: s.current_period_end,
      cancelRequestedAt: s.cancel_requested_at,
      lastFailureAt: s.last_failure_at,
    };
  });
}

/** Personal scope only: a family plan never changes it. */
export async function getPersonalSubscription(db: Db, userId: string) {
  const usage = await getQuota(db, userId);
  return {
    plan: usage[0]?.plan ?? null,
    overQuota: usage.some((u) => u.overQuota),
    usage,
    subscriptions: await describe(db, "user_id", userId),
  };
}

export async function getFamilySubscription(db: Db, userId: string, familyId: string) {
  await requireRole(db, userId, familyId, MANAGERS);
  const usage = await getQuota(db, userId, familyId);
  return {
    plan: usage[0]?.plan ?? null,
    overQuota: usage.some((u) => u.overQuota),
    usage,
    subscriptions: await describe(db, "family_id", familyId),
  };
}

/** Access continues to the end of the paid period. The database allows only the owner. */
export async function cancelSubscription(db: Db, subscriptionId: string) {
  unwrap(await db.rpc("cancel_subscription", { p_subscription_id: subscriptionId }));
}

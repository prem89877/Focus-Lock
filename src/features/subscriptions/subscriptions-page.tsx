"use client";

import Link from "next/link";
import { useState } from "react";

import { Badge, Confirm, ErrorState, Feedback, Loading, QuotaList, Select } from "../../components/ui/states.tsx";
import { useAction, useResource } from "../../hooks/use-resource.ts";
import {
  cancelRenewal,
  createOrder,
  getFamilyBilling,
  getPayment,
  getPersonalSubscription,
  listPlans,
  verifyPayment,
  type PaidPlanCode,
  type Plan,
  type ScopeSubscription,
} from "../../services/billing.ts";
import { listFamilies, type Family } from "../../services/focus.ts";
import {
  currentSubscription,
  overLimitAfter,
  planLimits,
  planName,
  priceLabel,
  subscriptionStatus,
} from "../app/billing-status.ts";
import { runCheckout, type Outcome } from "../app/checkout-flow.ts";
import { formatTime } from "../app/status.ts";
import { PaymentStatus } from "./payment-status.tsx";
import { loadCheckout, openCheckout, orderKeys, saveOrder } from "./razorpay.ts";

type ScopeProps = {
  title: string;
  plans: Plan[];
  data: ScopeSubscription;
  canManage: boolean;
  onChanged: () => void;
};

function ScopeCard({ title, plans, data, canManage, onChanged }: ScopeProps) {
  const [asking, setAsking] = useState(false);
  const action = useAction();
  const current = currentSubscription(data.subscriptions);
  const status = current ? subscriptionStatus(current.status) : null;
  const free = plans.find((p) => p.isDefault);
  const isPersonal = data.usage.some((q) => q.resource === "personal_devices");
  const excess = isPersonal && free ? overLimitAfter(data.usage, free) : [];
  const cancellable = canManage && current?.entitled && !current.cancelRequestedAt;

  return (
    <section className="card">
      <div className="row between">
        <h2>{title}</h2>
        {status ? <Badge tone={status.tone}>{status.label}</Badge> : <Badge tone="idle">No paid subscription</Badge>}
      </div>
      <dl className="facts">
        <div><dt>Current plan</dt><dd>{planName(plans, data.plan)}</dd></div>
        <div><dt>Applies to</dt><dd>{isPersonal ? "Your personal devices and rules" : "This family's devices and rules"}</dd></div>
        {current?.currentPeriodStart && (
          <>
            <div><dt>Paid plan</dt><dd>{planName(plans, current.plan)}</dd></div>
            <div><dt>Period start</dt><dd>{formatTime(current.currentPeriodStart)}</dd></div>
            <div><dt>{current.entitled ? "Access ends" : "Ended"}</dt><dd>{formatTime(current.currentPeriodEnd)}</dd></div>
            <div><dt>Automatic renewal</dt><dd>None. Each payment covers one period.</dd></div>
          </>
        )}
        {current?.cancelRequestedAt && <div><dt>Cancellation recorded</dt><dd>{formatTime(current.cancelRequestedAt)}</dd></div>}
        {current?.lastFailureAt && <div><dt>Last failed payment</dt><dd>{formatTime(current.lastFailureAt)}</dd></div>}
      </dl>
      <QuotaList quotas={data.usage} />
      {cancellable && (
        <button type="button" className="button destructive" onClick={() => setAsking(true)}>
          Cancel subscription
        </button>
      )}
      <Feedback error={action.error} message={action.message} />
      <Confirm
        open={asking}
        title="Cancel subscription"
        action="Cancel subscription"
        pending={action.pending}
        onClose={() => setAsking(false)}
        onConfirm={() => {
          if (!current) return;
          void action
            .run(async () => {
              await cancelRenewal(current.subscriptionId);
              onChanged();
              return "The server recorded your cancellation.";
            })
            .then(() => setAsking(false));
        }}
      >
        <p>
          Paid access stays until {formatTime(current?.currentPeriodEnd)}.
          {isPersonal ? " After that the Free limits apply." : " After that nothing new can be added to the family plan."}{" "}
          Devices, rules, members and assignments are kept. Only new additions over a limit are blocked.
        </p>
        <p>A cancellation cannot be undone here.</p>
        {excess.map((item) => (
          <p key={item.label} className="notice error">
            {item.label}: you use {item.used}, Free allows {item.limit}.
          </p>
        ))}
      </Confirm>
    </section>
  );
}

function PlanCard({ plan, current, selected, onSelect }: { plan: Plan; current: boolean; selected: boolean; onSelect?: () => void }) {
  return (
    <li className={`item plan${selected ? " selected" : ""}`}>
      <div className="row between">
        <h3>{plan.name}</h3>
        {current && <Badge tone="ok">Your current plan</Badge>}
      </div>
      <strong>{priceLabel(plan)}</strong>
      <span className="muted">{plan.scope === "family" ? "Family subscription" : "Individual subscription"}</span>
      <ul className="limits">
        {planLimits(plan).map((limit) => (
          <li key={limit.label}>
            <span>{limit.label}</span>
            <strong>{limit.value}</strong>
          </li>
        ))}
      </ul>
      {onSelect && (
        <button type="button" className={selected ? "button" : "button secondary"} aria-pressed={selected} onClick={onSelect}>
          {current ? "Pay for another period" : `Choose ${plan.name}`}
        </button>
      )}
    </li>
  );
}

type Billing = {
  plans: Plan[];
  personal: ScopeSubscription;
  families: Family[];
  family: ScopeSubscription | null;
};

export function SubscriptionsPage({ userId, email }: { userId: string; email: string }) {
  const [chosenFamily, setChosenFamily] = useState("");
  const [selected, setSelected] = useState<PaidPlanCode | null>(null);
  const [outcome, setOutcome] = useState<(Outcome & { plan: string }) | null>(null);
  const checkout = useAction();

  const billing = useResource<Billing & { familyId: string }>(`billing-${chosenFamily}`, async () => {
    const [plans, personal, families] = await Promise.all([listPlans(), getPersonalSubscription(), listFamilies()]);
    // Only owners and admins may read family billing; the server enforces this.
    const managed = families.filter((f) => f.role !== "member" && f.status === "active");
    const familyId = managed.find((f) => f.id === chosenFamily)?.id ?? managed[0]?.id ?? "";
    const family = familyId ? await getFamilyBilling(familyId) : null;
    return { plans, personal, families, family, familyId };
  });

  const data = billing.data;
  const managed = data?.families.filter((f) => f.role !== "member" && f.status === "active") ?? [];
  const family = managed.find((f) => f.id === data?.familyId);
  const plan = data?.plans.find((p) => p.code === selected);

  const pay = (target: Plan) =>
    void checkout.run(async () => {
      setOutcome(null);
      const planCode = target.code as PaidPlanCode;
      const familyId = planCode === "family" ? family?.id : undefined;
      const result = await runCheckout(
        {
          load: loadCheckout,
          createOrder,
          open: (order) => openCheckout(order, { description: `${target.name} plan`, email }),
          verify: verifyPayment,
          getPayment,
          keys: orderKeys(`${userId}:${planCode}:${familyId ?? ""}`),
          remember: (orderId) => saveOrder(userId, { orderId, plan: target.name, at: new Date().toISOString() }),
        },
        { planCode, ...(familyId && { familyId }) },
      );
      setOutcome({ ...result, plan: target.name });
      billing.reload();
    });

  return (
    <>
      <div className="row between">
        <h1>Subscriptions</h1>
        <div className="row">
          <button type="button" className="button secondary" onClick={billing.reload} disabled={billing.loading}>Refresh</button>
          <Link className="button secondary" href="/dashboard/subscriptions/payments">Payments</Link>
        </div>
      </div>
      <p className="muted">Your individual plan and a family plan are separate. Joining a family does not upgrade your personal plan.</p>
      {billing.error && <ErrorState error={billing.error} retry={billing.reload} />}
      {!data && !billing.error && <Loading label="Loading subscriptions" />}

      {outcome && (
        <section className="card" aria-live="polite">
          <h2>Latest payment</h2>
          <p className="notice">{outcome.note}</p>
          <PaymentStatus key={outcome.orderId} orderId={outcome.orderId} plan={outcome.plan} onCaptured={billing.reload} />
          <button type="button" className="button secondary" onClick={billing.reload}>Refresh subscription</button>
        </section>
      )}

      {data && (
        <>
          <ScopeCard title="Individual subscription" plans={data.plans} data={data.personal} canManage onChanged={billing.reload} />

          {managed.length > 1 && (
            <Select label="Family" value={data.familyId} onChange={setChosenFamily} options={managed.map((f) => [f.id, f.name])} />
          )}
          {family && data.family && (
            <ScopeCard
              key={family.id}
              title={`Family subscription: ${family.name}`}
              plans={data.plans}
              data={data.family}
              canManage={family.role === "owner"}
              onChanged={billing.reload}
            />
          )}
          {family?.role === "admin" && <p className="muted">Only the family owner can buy or cancel the family plan.</p>}
          {!family && (
            <p className="muted">
              {data.families.length
                ? "Family billing is visible only to the family's owner and admins."
                : "Create a family before choosing the Family plan."}{" "}
              <Link href="/dashboard/family">Open Family</Link>
            </p>
          )}

          <section className="card">
            <h2>Compare plans</h2>
            <ul className="plans">
              {data.plans.map((p) => {
                const isFamily = p.scope === "family";
                const allowed = !p.isDefault && p.price && (!isFamily || family?.role === "owner");
                return (
                  <PlanCard
                    key={p.code}
                    plan={p}
                    current={(isFamily ? data.family?.plan : data.personal.plan) === p.code}
                    selected={selected === p.code}
                    onSelect={allowed ? () => setSelected(p.code as PaidPlanCode) : undefined}
                  />
                );
              })}
            </ul>
            <p className="muted">To move to Free, cancel the individual subscription. Free applies when the paid period ends.</p>
          </section>

          {plan?.price && (
            <section className="card" aria-label="Confirm your purchase">
              <h2>Confirm {plan.name}</h2>
              <dl className="facts">
                <div><dt>Current plan</dt><dd>{planName(data.plans, plan.scope === "family" ? (data.family?.plan ?? null) : data.personal.plan)}</dd></div>
                <div><dt>New payment</dt><dd>{priceLabel(plan)}</dd></div>
                {plan.scope === "family" && <div><dt>Family</dt><dd>{family?.name}</dd></div>}
                {planLimits(plan).map((l) => (
                  <div key={l.label}><dt>{l.label}</dt><dd>{l.value}</dd></div>
                ))}
              </dl>
              <p className="muted">
                One-time payment through Razorpay. The plan changes only after the server verifies it. Paying during a running
                period adds time to it. An earlier cancellation may still show until the server clears it.
              </p>
              <div className="row end">
                <button type="button" className="button secondary" disabled={checkout.pending} onClick={() => setSelected(null)}>Back</button>
                <button type="button" className="button" disabled={checkout.pending} onClick={() => pay(plan)}>
                  {checkout.pending ? "Payment in progress…" : "Continue to payment"}
                </button>
              </div>
              <Feedback error={checkout.error} message={checkout.message} />
            </section>
          )}
        </>
      )}
    </>
  );
}

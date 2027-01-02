"use client";

import { useRef, useState } from "react";

import { Badge } from "../../components/ui/states.tsx";
import { useResource } from "../../hooks/use-resource.ts";
import { getPayment } from "../../services/billing.ts";
import { formatAmount, paymentStatus } from "../app/billing-status.ts";
import { formatTime } from "../app/status.ts";

type Props = { orderId: string; plan?: string; onCaptured?: () => void };

/** Everything shown here is read from the server for the signed-in payer. */
export function PaymentStatus({ orderId, plan, onCaptured }: Props) {
  const [settled, setSettled] = useState(false);
  const notified = useRef(false);
  const payment = useResource(
    `payment-${orderId}`,
    async () => {
      const data = await getPayment(orderId);
      setSettled(paymentStatus(data.status).final);
      // A confirmation can arrive after checkout closed, so the caller refreshes what depends on it.
      if (data.status === "captured" && !notified.current) {
        notified.current = true;
        onCaptured?.();
      }
      return data;
    },
    settled ? 0 : 10_000,
  );
  const data = payment.data;
  const view = data ? paymentStatus(data.status) : null;

  return (
    <div className="item">
      <div className="row between">
        <strong>{plan ?? "Payment"}</strong>
        {view && <Badge tone={view.tone}>{view.label}</Badge>}
      </div>
      {data && (
        <dl className="facts">
          <div><dt>Amount</dt><dd>{formatAmount(data.amountMinor, data.currency)}</dd></div>
          <div><dt>Currency</dt><dd>{data.currency}</dd></div>
          <div><dt>Order created</dt><dd>{formatTime(data.createdAt)}</dd></div>
          {data.periodStart && <div><dt>Period start</dt><dd>{formatTime(data.periodStart)}</dd></div>}
          {data.periodEnd && <div><dt>Period end</dt><dd>{formatTime(data.periodEnd)}</dd></div>}
        </dl>
      )}
      <span className="muted">Order reference: {orderId}</span>
      {payment.error && <p className="notice error" role="alert">{payment.error.message}</p>}
      {!data && !payment.error && <span className="muted" role="status">Checking status…</span>}
      <button type="button" className="button secondary" disabled={payment.loading} onClick={payment.reload}>
        {payment.loading ? "Checking…" : "Check status"}
      </button>
    </div>
  );
}

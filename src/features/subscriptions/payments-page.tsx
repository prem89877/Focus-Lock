"use client";

import { useState, useSyncExternalStore, type FormEvent } from "react";

import { Field } from "../../components/ui/field.tsx";
import { Empty } from "../../components/ui/states.tsx";
import { formatTime } from "../app/status.ts";
import { PaymentStatus } from "./payment-status.tsx";
import { savedOrders } from "./razorpay.ts";

const subscribe = () => () => {};

export function PaymentsPage({ userId }: { userId: string }) {
  // A string snapshot stays stable between renders; the server renders nothing.
  const saved = useSyncExternalStore(subscribe, () => JSON.stringify(savedOrders(userId)), () => null);
  const orders = saved ? (JSON.parse(saved) as ReturnType<typeof savedOrders>) : [];
  const [input, setInput] = useState("");
  const [looked, setLooked] = useState("");

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setLooked(input.trim());
  };

  return (
    <>
      <h1>Payments</h1>
      <p className="muted">
        A full payment history and receipts are not available yet. This page lists orders started in this browser, and you
        can check any of your own orders by its reference.
      </p>
      <form className="card" onSubmit={submit}>
        <Field label="Order reference" placeholder="order_…" value={input} maxLength={100} onChange={(e) => setInput(e.target.value)} />
        <button type="submit" className="button secondary" disabled={!input.trim()}>Find payment</button>
        {looked && <PaymentStatus key={looked} orderId={looked} />}
      </form>
      {saved !== null && orders.length === 0 && (
        <Empty title="No orders from this browser">
          <p>Orders you start here will be listed.</p>
        </Empty>
      )}
      {orders.length > 0 && (
        <section className="card">
          <h2>Started in this browser</h2>
          {orders.map((order) => (
            <div key={order.orderId}>
              <span className="muted">{formatTime(order.at)}</span>
              <PaymentStatus orderId={order.orderId} plan={order.plan} />
            </div>
          ))}
        </section>
      )}
    </>
  );
}

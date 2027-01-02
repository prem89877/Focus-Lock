"use client";

import { useState, type FormEvent } from "react";

import { Field } from "../../components/ui/field.tsx";
import { Feedback } from "../../components/ui/states.tsx";
import { useAction } from "../../hooks/use-resource.ts";
import { cleanCode } from "./family-status.ts";

/** The backend sends no email and returns the code once, so the inviter passes it on. */
export function InviteForm({ title, send, onSent }: { title: string; send: (email: string) => Promise<{ token: string }>; onSent: () => void }) {
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [copied, setCopied] = useState(false);
  const action = useAction();

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void action.run(async () => {
      const { token } = await send(email.trim());
      setCode(token);
      setCopied(false);
      setEmail("");
      onSent();
      return "Invitation created. No email was sent.";
    });
  };

  return (
    <form className="card" onSubmit={submit}>
      <h2>{title}</h2>
      <Field label="Their email address" type="email" required maxLength={254} value={email} onChange={(e) => setEmail(e.target.value)} error={action.error?.fields.email} />
      <button type="submit" className="button" disabled={action.pending}>
        {action.pending ? "Creating…" : "Create invitation"}
      </button>
      <Feedback error={action.error} message={action.message} />
      {code && (
        <div className="item">
          <strong>Send this code to them now. It is shown only once.</strong>
          <code className="code">{code}</code>
          <button
            type="button"
            className="button secondary"
            onClick={() => {
              navigator.clipboard?.writeText(code).then(
                () => setCopied(true),
                () => setCopied(false),
              );
            }}
          >
            {copied ? "Copied" : "Copy code"}
          </button>
        </div>
      )}
    </form>
  );
}

export function AcceptForm({ title, accept, onAccepted }: { title: string; accept: (code: string) => Promise<unknown>; onAccepted: () => void }) {
  const [code, setCode] = useState("");
  const action = useAction();

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void action.run(async () => {
      await accept(cleanCode(code));
      setCode("");
      onAccepted();
      return "Invitation accepted.";
    });
  };

  return (
    <form className="card" onSubmit={submit}>
      <h2>{title}</h2>
      <p className="muted">Sign in with the email address that was invited, then paste the code.</p>
      <Field label="Invitation code" required autoComplete="off" value={code} onChange={(e) => setCode(e.target.value)} />
      <button type="submit" className="button secondary" disabled={action.pending || !cleanCode(code)}>
        {action.pending ? "Checking…" : "Accept invitation"}
      </button>
      <Feedback error={action.error} message={action.message} />
    </form>
  );
}

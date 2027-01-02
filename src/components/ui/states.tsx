"use client";

import { useEffect, useRef, type ReactNode } from "react";

import { quotaView, type Step, type Tone } from "../../features/app/status.ts";
import type { ApiError } from "../../services/api-client.ts";
import type { Quota } from "../../services/focus.ts";

export function Loading({ label = "Loading" }: { label?: string }) {
  return (
    <div className="skeletons" role="status" aria-label={label}>
      <div className="skeleton" />
      <div className="skeleton" />
      <div className="skeleton short" />
    </div>
  );
}

export function ErrorState({ error, retry }: { error: ApiError; retry?: () => void }) {
  const title =
    error.status === 403
      ? "You do not have permission"
      : error.status === 404
        ? "Not found"
        : error.code === "NETWORK" || error.code === "TIMEOUT"
          ? "Connection problem"
          : "Could not load this";
  return (
    <div className="card state" role="alert">
      <h2>{title}</h2>
      <p>{error.message}</p>
      {retry && error.status !== 403 && error.status !== 404 && (
        <button type="button" className="button secondary" onClick={retry}>
          Try again
        </button>
      )}
    </div>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="card state">
      <h2>{title}</h2>
      {children}
    </div>
  );
}

/** Result of the last write, announced to screen readers. */
export function Feedback({ error, message }: { error: ApiError | null; message: string | null }) {
  if (error) {
    return (
      <div className="notice error" role="alert">
        {error.message}
        {Object.entries(error.fields).map(([field, text]) => (
          <div key={field}>
            {field}: {text}
          </div>
        ))}
      </div>
    );
  }
  return message ? (
    <p className="notice success" role="status">
      {message}
    </p>
  ) : null;
}

const MARKS: Record<Tone, string> = { ok: "✓", warn: "…", bad: "!", idle: "–" };

/** Symbol plus text, so colour is never the only signal. */
export function Badge({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <span className={`badge ${tone}`}>
      <span aria-hidden="true">{MARKS[tone]}</span> {children}
    </span>
  );
}

export function PolicyPath({ steps }: { steps: Step[] }) {
  return (
    <ol className="path" aria-label="Latest policy progress">
      {steps.map((step) => (
        <li key={step.label} className={step.done ? "done" : ""}>
          <strong>
            <span aria-hidden="true">{step.done ? "✓ " : "○ "}</span>
            {step.label}
          </strong>
          <span>{step.note}</span>
        </li>
      ))}
    </ol>
  );
}

export function QuotaList({ quotas, resources }: { quotas: Quota[]; resources?: string[] }) {
  const rows = quotas.filter((q) => !resources || resources.includes(q.resource));
  return (
    <ul className="quotas">
      {rows.map((q) => {
        const view = quotaView(q);
        return (
          <li key={q.resource}>
            <div className="row between">
              <strong>{view.label}</strong>
              <span>{view.usage}</span>
            </div>
            {q.limit !== null && q.limit > 0 && (
              <meter min={0} max={q.limit} value={Math.min(q.used, q.limit)} aria-label={`${view.label}: ${view.usage}`} />
            )}
            <span className="muted">{view.remaining}</span>
            {view.over && (
              <p className="notice error">
                Over your plan limit. Everything you have is kept; new additions are restricted until you are back within the limit.
              </p>
            )}
          </li>
        );
      })}
    </ul>
  );
}

type ConfirmProps = {
  open: boolean;
  title: string;
  children: ReactNode;
  action: string;
  pending: boolean;
  onConfirm: () => void;
  onClose: () => void;
};

export function Confirm({ open, title, children, action, pending, onConfirm, onClose }: ConfirmProps) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);
  return (
    <dialog ref={ref} className="dialog glass" aria-label={title} onClose={onClose}>
      <h2>{title}</h2>
      <div>{children}</div>
      <div className="row end">
        <button type="button" className="button secondary" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="button destructive" disabled={pending} onClick={onConfirm}>
          {pending ? "Working…" : action}
        </button>
      </div>
    </dialog>
  );
}

export function Pager({ page, pages, total, onPage }: { page: number; pages: number; total: number; onPage: (p: number) => void }) {
  if (pages <= 1) return null;
  return (
    <nav className="row between" aria-label="Pages">
      <button type="button" className="button secondary" disabled={page <= 1} onClick={() => onPage(page - 1)}>
        Previous
      </button>
      <span>
        Page {page} of {pages} ({total} items)
      </span>
      <button type="button" className="button secondary" disabled={page >= pages} onClick={() => onPage(page + 1)}>
        Next
      </button>
    </nav>
  );
}

export function Select({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: [string, string][];
}) {
  return (
    <label className="select">
      <span>{label}</span>
      <select value={value} onChange={(event) => onChange(event.target.value)}>
        {options.map(([key, text]) => (
          <option key={key} value={key}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );
}

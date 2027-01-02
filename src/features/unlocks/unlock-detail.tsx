"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { Badge, Confirm, ErrorState, Feedback, Loading, PolicyPath } from "../../components/ui/states.tsx";
import { useAction, useResource } from "../../hooks/use-resource.ts";
import { cancelUnlock, completeCooldown, getUnlock, revokeUnlock } from "../../services/family.ts";
import { listDeviceSync } from "../../services/focus.ts";
import { approvalNeeded, countdown, modeLabel, stageView, statusView, unlockActions, unlockSteps } from "../app/family-status.ts";
import { deviceHealth, formatTime } from "../app/status.ts";

/** Visual only. When it reaches zero the server is asked again. */
function Countdown({ until, onDone }: { until: string; onDone: () => void }) {
  const [now, setNow] = useState<number | null>(null);
  const left = now === null ? null : countdown(until, now);
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(Date.now());
      if (countdown(until, Date.now()) === null) {
        clearInterval(timer);
        onDone();
      }
    }, 1000);
    return () => clearInterval(timer);
    // onDone is the stable reload function from useResource.
  }, [until, onDone]);
  return (
    <p>
      <strong className="timer">{left ?? (now === null ? "…" : "Checking with the server…")}</strong>
    </p>
  );
}

export function UnlockDetailView({ requestId }: { requestId: string }) {
  const detail = useResource(`unlock-${requestId}`, () => getUnlock(requestId), 15_000);
  const sync = useResource(`unlock-sync-${requestId}`, listDeviceSync, 30_000);
  const [ask, setAsk] = useState<"cancel" | "end" | null>(null);
  const action = useAction();

  if (detail.error && !detail.data) return <ErrorState error={detail.error} retry={detail.reload} />;
  if (!detail.data) return <Loading label="Loading request" />;
  const unlock = detail.data;
  const view = statusView(unlock.status);
  const stage = stageView(unlock.enforcement.stage);
  const can = unlockActions(unlock);
  const device = sync.data?.find((d) => d.deviceId === unlock.deviceId);
  const until = unlock.status === "cooling_down" ? unlock.availableAt : unlock.status === "approved" ? unlock.expiresAt : null;

  const run = (work: () => Promise<string>) =>
    action.run(async () => {
      try {
        return await work();
      } finally {
        detail.reload();
      }
    });

  return (
    <>
      <div className="row between">
        <h1>Unlock request</h1>
        <Badge tone={view.tone}>{view.label}</Badge>
      </div>
      {detail.error && <ErrorState error={detail.error} retry={detail.reload} />}
      <Feedback error={action.error} message={action.message} />

      <section className="card">
        {until && !can.complete && (
          <>
            <h2>{unlock.status === "cooling_down" ? "Cooldown remaining (approximate)" : "Unlock time remaining (approximate)"}</h2>
            <Countdown key={until} until={until} onDone={detail.reload} />
          </>
        )}
        {can.complete && <p className="notice success">The server reports the cooldown is over.</p>}
        <dl className="facts">
          <div><dt>Type</dt><dd>{unlock.type === "emergency" ? "Emergency" : modeLabel(unlock.mode)}</dd></div>
          <div><dt>Unlock length</dt><dd>{unlock.windowMinutes} minutes</dd></div>
          <div><dt>Approval needed</dt><dd>{approvalNeeded(unlock.approvalType)}</dd></div>
          <div><dt>Requested</dt><dd>{formatTime(unlock.requestedAt)}</dd></div>
          {unlock.availableAt && <div><dt>Cooldown ends</dt><dd>{formatTime(unlock.availableAt)}</dd></div>}
          <div><dt>Activated</dt><dd>{formatTime(unlock.approvedAt, "Not activated")}</dd></div>
          <div><dt>Expires</dt><dd>{formatTime(unlock.expiresAt, "Not set")}</dd></div>
          {unlock.closedAt && <div><dt>Closed</dt><dd>{formatTime(unlock.closedAt)}</dd></div>}
        </dl>
        <div className="row">
          {can.complete && (
            <button type="button" className="button" disabled={action.pending}
              onClick={() => void run(async () => {
                const { status } = await completeCooldown(requestId);
                return status === "approved" ? "Unlock activated. Your device still has to apply it." : `Request is ${statusView(status).label}.`;
              })}>
              Activate unlock
            </button>
          )}
          {can.cancel && <button type="button" className="button destructive" onClick={() => setAsk("cancel")}>Cancel request</button>}
          {can.end && <button type="button" className="button destructive" onClick={() => setAsk("end")}>End unlock now</button>}
        </div>
      </section>

      <section className="card">
        <h2>On your device</h2>
        <Badge tone={stage.tone}>{stage.label}</Badge>
        {unlock.approvedAt && <PolicyPath steps={unlockSteps(unlock)} />}
        <p className="muted">
          {device ? `${device.name}: ${deviceHealth(device, device).label}. ` : ""}
          Last device report: {formatTime(unlock.enforcement.lastDeviceReportAt, "None")}.
          {device?.errorCode && ` Error: ${device.errorCode}.`}
        </p>
        <p className="muted">Your blocking rules are never changed or deleted by a temporary unlock.</p>
      </section>

      <section className="card">
        <h2>History</h2>
        <ul className="list">
          {unlock.history.map((entry, index) => (
            <li key={index} className="item">
              <strong>{entry.decision.charAt(0).toUpperCase() + entry.decision.slice(1)}</strong>
              <span className="muted">{formatTime(entry.at)}, by {entry.actor === "system" ? "the system" : "a person"}</span>
            </li>
          ))}
        </ul>
      </section>
      <Link className="button secondary" href="/dashboard/unlock-requests">Back to unlock requests</Link>

      <Confirm open={!!ask} title={ask === "end" ? "End unlock" : "Cancel request"} action={ask === "end" ? "End unlock" : "Cancel request"}
        pending={action.pending} onClose={() => setAsk(null)}
        onConfirm={() =>
          void run(async () => {
            if (ask === "end") await revokeUnlock(requestId);
            else await cancelUnlock(requestId);
            return ask === "end" ? "Unlock ended. Your device still has to restore restrictions." : "Request cancelled.";
          }).then(() => setAsk(null))
        }>
        <p>{ask === "end" ? "Restrictions return once your device applies the new policy." : "You can make a new request later."}</p>
      </Confirm>
    </>
  );
}

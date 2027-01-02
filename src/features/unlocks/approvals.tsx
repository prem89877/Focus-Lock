"use client";

import { useState } from "react";

import { Badge, Confirm, Empty, ErrorState, Feedback, Loading } from "../../components/ui/states.tsx";
import { useAction, useResource } from "../../hooks/use-resource.ts";
import { decideUnlock, listApprovals, revokeUnlock, type Approval } from "../../services/family.ts";
import { REASONS, splitApprovals, statusView } from "../app/family-status.ts";
import { formatTime } from "../app/status.ts";

type Ask = { item: Approval; kind: "approve" | "reject" | "end" };

const TITLES = { approve: "Approve unlock", reject: "Reject unlock", end: "End unlock" };

export function Approvals({ kind }: { kind: "family" | "partner" }) {
  const approvals = useResource(`approvals-${kind}`, listApprovals, 30_000);
  const [ask, setAsk] = useState<Ask | null>(null);
  const action = useAction();
  const { pending, open } = splitApprovals(approvals.data ?? [], kind);

  const card = (item: Approval) => {
    const view = statusView(item.status);
    return (
      <li key={item.requestId} className="item">
        <div className="row between">
          <strong>{item.requesterName ?? "Unnamed person"}</strong>
          <Badge tone={view.tone}>{view.label}</Badge>
        </div>
        <span>Rule: {item.ruleName}</span>
        <span className="muted">
          Reason: {REASONS.find(([key]) => key === item.reasonCode)?.[1] ?? item.reasonCode}. Requested {formatTime(item.requestedAt)}.
          {item.status === "pending" && item.decisionDeadline && ` Decide before ${formatTime(item.decisionDeadline)}.`}
          {item.status === "approved" && item.expiresAt && ` Ends ${formatTime(item.expiresAt)}.`}
        </span>
        <div className="row">
          {item.status === "pending" ? (
            <>
              <button type="button" className="button" onClick={() => setAsk({ item, kind: "approve" })}>Approve</button>
              <button type="button" className="button destructive" onClick={() => setAsk({ item, kind: "reject" })}>Reject</button>
            </>
          ) : (
            <button type="button" className="button destructive" onClick={() => setAsk({ item, kind: "end" })}>End this unlock</button>
          )}
        </div>
      </li>
    );
  };

  return (
    <>
      <div className="row between">
        <h1>{kind === "family" ? "Family emergency approvals" : "Partner approvals"}</h1>
        <button type="button" className="button secondary" onClick={approvals.reload} disabled={approvals.loading}>Refresh</button>
      </div>
      <p className="muted">
        {kind === "family"
          ? "Emergency unlocks from family members. Only owners and admins of that family can decide. An emergency unlock lasts 15 minutes."
          : "Requests from people who chose you as their accountability partner."}
        {" "}You can never approve your own request.
      </p>
      {approvals.error && <ErrorState error={approvals.error} retry={approvals.reload} />}
      {!approvals.data && !approvals.error && <Loading label="Loading requests" />}
      <Feedback error={action.error} message={action.message} />
      {approvals.data && pending.length === 0 && <Empty title="Nothing to decide" />}
      <ul className="list">{pending.map(card)}</ul>
      {open.length > 0 && (
        <>
          <h2>Open unlocks you can end</h2>
          <ul className="list">{open.map(card)}</ul>
        </>
      )}
      <p className="muted">Past decisions and device details are not available to approvers yet.</p>
      <Confirm
        open={!!ask}
        title={ask ? TITLES[ask.kind] : "Confirm"}
        action={ask ? TITLES[ask.kind] : "Confirm"}
        pending={action.pending}
        onClose={() => setAsk(null)}
        onConfirm={() => {
          if (!ask) return;
          void action
            .run(async () => {
              const { item, kind: what } = ask;
              try {
                if (what === "end") await revokeUnlock(item.requestId);
                else await decideUnlock(item.requestId, what === "approve");
              } finally {
                approvals.reload();
              }
              return what === "end" ? "Unlock ended." : what === "approve" ? "Approved. The device has not applied it yet." : "Rejected.";
            })
            .then(() => setAsk(null));
        }}
      >
        <p>{ask && `${ask.item.requesterName ?? "Unnamed person"}, rule ${ask.item.ruleName}.`}</p>
      </Confirm>
    </>
  );
}

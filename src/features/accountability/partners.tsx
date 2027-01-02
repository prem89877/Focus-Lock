"use client";

import Link from "next/link";
import { useState } from "react";

import { Badge, Confirm, ErrorState, Feedback, Loading } from "../../components/ui/states.tsx";
import { useAction, useResource } from "../../hooks/use-resource.ts";
import { acceptPartnerInvitation, invitePartner, listPartners, revokePartner, type Partner } from "../../services/family.ts";
import { statusView } from "../app/family-status.ts";
import { AcceptForm, InviteForm } from "../app/invite-code.tsx";
import { formatTime } from "../app/status.ts";

const nameOf = (p: Partner) => p.displayName ?? p.invitedEmail ?? "Unnamed person";

export function Partners() {
  const partners = useResource("partners", listPartners);
  const [ask, setAsk] = useState<Partner | null>(null);
  const action = useAction();

  const group = (title: string, role: Partner["role"], empty: string) => {
    const items = partners.data?.filter((p) => p.role === role) ?? [];
    return (
      <section className="card">
        <h2>{title}</h2>
        {partners.data && items.length === 0 && <p className="muted">{empty}</p>}
        <ul className="list">
          {items.map((p) => {
            const view = statusView(p.status);
            const open = p.status === "active" || p.status === "pending";
            return (
              <li key={p.partnershipId} className="item">
                <div className="row between">
                  <strong>{nameOf(p)}</strong>
                  <Badge tone={view.tone}>{p.status === "pending" ? "Invitation pending" : view.label}</Badge>
                </div>
                <span className="muted">
                  {p.createdAt && `Created ${formatTime(p.createdAt)}. `}
                  {p.acceptedAt && `Accepted ${formatTime(p.acceptedAt)}. `}
                  {p.expiresAt && `Expires ${formatTime(p.expiresAt)}.`}
                </span>
                {open && (
                  <button type="button" className="button destructive" onClick={() => setAsk(p)}>
                    {p.status === "pending" ? "Cancel invitation" : "End partnership"}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      </section>
    );
  };

  return (
    <>
      <div className="row between">
        <h1>Accountability</h1>
        <div className="row">
          <button type="button" className="button secondary" onClick={partners.reload} disabled={partners.loading}>Refresh</button>
          <Link className="button" href="/dashboard/accountability/approvals">Approval requests</Link>
        </div>
      </div>
      <p className="muted">
        A partner can only decide unlock requests you send to them. They do not see your browsing history, devices or rules,
        and get no family permissions.
      </p>
      {partners.error && <ErrorState error={partners.error} retry={partners.reload} />}
      {!partners.data && !partners.error && <Loading label="Loading partners" />}
      <Feedback error={action.error} message={action.message} />
      {group("Your partners", "protected", "You have not invited a partner.")}
      {group("People you support", "partner", "You are not anyone's partner.")}
      <InviteForm title="Invite a partner" send={invitePartner} onSent={partners.reload} />
      <AcceptForm title="Accept a partner invitation" accept={acceptPartnerInvitation} onAccepted={partners.reload} />
      <p className="muted">Invitations sent to you cannot be listed or declined. An unused code simply expires.</p>
      <Confirm
        open={!!ask}
        title={ask?.status === "pending" ? "Cancel invitation" : "End partnership"}
        action="Confirm"
        pending={action.pending}
        onClose={() => setAsk(null)}
        onConfirm={() => {
          if (!ask) return;
          void action
            .run(async () => {
              await revokePartner(ask.partnershipId);
              partners.reload();
              return ask.status === "pending" ? "Invitation cancelled." : "Partnership ended.";
            })
            .then(() => setAsk(null));
        }}
      >
        <p>{ask && `This applies to ${nameOf(ask)}. Open unlock requests that depend on it may end.`}</p>
      </Confirm>
    </>
  );
}

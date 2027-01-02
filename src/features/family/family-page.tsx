"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";

import { Field } from "../../components/ui/field.tsx";
import { Badge, Confirm, Empty, ErrorState, Feedback, Loading, QuotaList, Select } from "../../components/ui/states.tsx";
import { useAction, useResource } from "../../hooks/use-resource.ts";
import {
  acceptFamilyInvitation,
  changeRole,
  createFamily,
  decideFamilyDevice,
  getFamilySubscription,
  inviteMember,
  listInvitations,
  listMembers,
  removeFamilyDevice,
  removeMember,
  requestFamilyDevice,
  revokeInvitation,
} from "../../services/family.ts";
import { getQuota, listDevices, listFamilies, type Family } from "../../services/focus.ts";
import { memberActions, ROLE_LABELS } from "../app/family-status.ts";
import { AcceptForm, InviteForm } from "../app/invite-code.tsx";
import { formatTime, platformLabel } from "../app/status.ts";

type Ask = { title: string; body: string; action: string; work: () => Promise<unknown>; done: string };

function CreateFamily({ onCreated }: { onCreated: () => void }) {
  const [name, setName] = useState("");
  const action = useAction();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void action.run(async () => {
      await createFamily(name.trim());
      onCreated();
      return "Family created.";
    });
  };
  return (
    <form className="card" onSubmit={submit}>
      <h2>Create a family</h2>
      <p className="muted">A Family plan covers 6 members including you, 15 family devices and unlimited family rules.</p>
      <Field label="Family name" required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} error={action.error?.fields.name} />
      <button type="submit" className="button" disabled={action.pending || !name.trim()}>
        {action.pending ? "Creating…" : "Create family"}
      </button>
      <Feedback error={action.error} message={action.message} />
    </form>
  );
}

function FamilyView({ family, userId }: { family: Family; userId: string }) {
  const manager = family.role !== "member";
  const members = useResource(`members-${family.id}`, () => listMembers(family.id));
  const quota = useResource(`family-quota-${family.id}`, () => getQuota(family.id));
  const devices = useResource(`family-devices-${family.id}`, listDevices);
  // Invitations and subscription are readable by owners and admins only.
  const invitations = useResource(`invites-${family.id}`, async () => (manager ? listInvitations(family.id) : []));
  const subscription = useResource(`sub-${family.id}`, async () => (manager ? getFamilySubscription(family.id) : null));
  const [ask, setAsk] = useState<Ask | null>(null);
  const [chosen, setChosen] = useState("");
  const action = useAction();

  const reload = () => [members, quota, devices, invitations, subscription].forEach((r) => r.reload());
  const run = (work: () => Promise<unknown>, done: string) =>
    action.run(async () => {
      await work();
      reload();
      return done;
    });

  const all = devices.data?.items.filter((d) => d.status === "active") ?? [];
  const managed = all.filter((d) => d.familyId === family.id);
  const requested = all.filter((d) => d.familyRequestedId === family.id);
  const mine = all.filter((d) => d.userId === userId && !d.familyId && !d.familyRequestedId);
  const owner = members.data?.find((m) => m.role === "owner");
  const nameOf = (id: string) => members.data?.find((m) => m.userId === id)?.displayName ?? "Unnamed member";

  return (
    <>
      <section className="card" aria-label="Family overview">
        <div className="row between">
          <h2>{family.name}</h2>
          <Badge tone={family.status === "active" ? "ok" : "idle"}>{family.status === "active" ? "Active" : family.status}</Badge>
        </div>
        <dl className="facts">
          <div><dt>Owner</dt><dd>{owner ? (owner.displayName ?? "Unnamed member") : "…"}</dd></div>
          <div><dt>Your role</dt><dd>{ROLE_LABELS[family.role]}</dd></div>
          {manager && <div><dt>Pending invitations</dt><dd>{invitations.data?.length ?? "…"}</dd></div>}
          {manager && <div><dt>Subscription plan</dt><dd>{subscription.data ? (subscription.data.plan ?? "No plan") : "…"}</dd></div>}
        </dl>
        {quota.error && <ErrorState error={quota.error} retry={quota.reload} />}
        {quota.data && <QuotaList quotas={quota.data} />}
        <p className="muted">
          Family devices and rules never use personal quota. Family membership does not give anyone an individual Premium plan.
        </p>
        <div className="row">
          <Link className="button secondary" href="/dashboard/rules">Blocking rules</Link>
          {manager && <Link className="button secondary" href="/dashboard/family/approvals">Emergency approvals</Link>}
        </div>
      </section>

      <Feedback error={action.error} message={action.message} />

      <section className="card">
        <h2>Members</h2>
        {members.error && <ErrorState error={members.error} retry={members.reload} />}
        {!members.data && !members.error && <Loading label="Loading members" />}
        <ul className="list">
          {members.data?.map((member) => {
            const can = memberActions(family.role, userId, member);
            const label = member.displayName ?? "Unnamed member";
            return (
              <li key={member.userId} className="item">
                <div className="row between">
                  <strong>{label}{member.userId === userId ? " (you)" : ""}</strong>
                  <Badge tone="idle">{ROLE_LABELS[member.role]}</Badge>
                </div>
                <span className="muted">
                  Joined {formatTime(member.joinedAt)}
                  {manager ? `. Family devices: ${managed.filter((d) => d.userId === member.userId).length}` : ""}
                </span>
                {(can.changeRole || can.remove) && (
                  <div className="row">
                    {can.changeRole && (
                      <button type="button" className="button secondary" disabled={action.pending}
                        onClick={() => void run(() => changeRole(family.id, member.userId, member.role === "admin" ? "member" : "admin"), "Role updated.")}>
                        {member.role === "admin" ? "Make member" : "Make admin"}
                      </button>
                    )}
                    {can.remove && (
                      <button type="button" className="button destructive"
                        onClick={() => setAsk({ title: "Remove member", body: `Remove ${label} from ${family.name}?`, action: "Remove", work: () => removeMember(family.id, member.userId), done: "Member removed." })}>
                        Remove
                      </button>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
        <p className="muted">Leaving a family and transferring ownership are not available yet.</p>
      </section>

      {manager && (
        <>
          <InviteForm title="Invite a member" send={(email) => inviteMember(family.id, email)} onSent={reload} />
          <section className="card">
            <h2>Pending invitations</h2>
            {invitations.error && <ErrorState error={invitations.error} retry={invitations.reload} />}
            {invitations.data?.length === 0 && <p className="muted">No pending invitations.</p>}
            <ul className="list">
              {invitations.data?.map((invite) => (
                <li key={invite.id} className="item">
                  <strong>{invite.email ?? "No email"}</strong>
                  <span className="muted">Created {formatTime(invite.createdAt)}. Expires {formatTime(invite.expiresAt)}.</span>
                  <button type="button" className="button destructive"
                    onClick={() => setAsk({ title: "Revoke invitation", body: `The code sent to ${invite.email ?? "this person"} will stop working.`, action: "Revoke", work: () => revokeInvitation(family.id, invite.id), done: "Invitation revoked." })}>
                    Revoke
                  </button>
                </li>
              ))}
            </ul>
          </section>
        </>
      )}

      <section className="card">
        <h2>{manager ? "Family devices" : "Your family devices"}</h2>
        {devices.error && <ErrorState error={devices.error} retry={devices.reload} />}
        {devices.data && managed.length === 0 && <p className="muted">No family-managed devices.</p>}
        <ul className="list">
          {managed.map((device) => (
            <li key={device.id} className="item">
              <strong>{device.name}</strong>
              <span className="muted">{platformLabel(device.platform)}. Used by {nameOf(device.userId)}.</span>
              {manager && (
                <button type="button" className="button destructive"
                  onClick={() => setAsk({ title: "Remove from family", body: `${device.name} becomes a personal device again.`, action: "Remove", work: () => removeFamilyDevice(device.id), done: "Device removed from the family." })}>
                  Remove from family
                </button>
              )}
            </li>
          ))}
          {requested.map((device) => (
            <li key={device.id} className="item">
              <div className="row between">
                <strong>{device.name}</strong>
                <Badge tone="warn">Waiting for approval</Badge>
              </div>
              <span className="muted">{platformLabel(device.platform)}. Requested by {nameOf(device.userId)}.</span>
              {manager && (
                <div className="row">
                  <button type="button" className="button" disabled={action.pending} onClick={() => void run(() => decideFamilyDevice(device.id, true), "Device approved.")}>Approve</button>
                  <button type="button" className="button destructive" disabled={action.pending} onClick={() => void run(() => decideFamilyDevice(device.id, false), "Device rejected.")}>Reject</button>
                </div>
              )}
            </li>
          ))}
        </ul>
        {mine.length > 0 && (
          <div className="row">
            <Select label="Add one of your devices" value={chosen} onChange={setChosen}
              options={[["", "Choose a device"], ...mine.map((d): [string, string] => [d.id, d.name])]} />
            <button type="button" className="button secondary" disabled={!chosen || action.pending}
              onClick={() => void run(async () => { await requestFamilyDevice(chosen, family.id); setChosen(""); }, "Family assignment requested.")}>
              Add to family
            </button>
          </div>
        )}
      </section>

      <Confirm open={!!ask} title={ask?.title ?? "Confirm"} action={ask?.action ?? "Confirm"} pending={action.pending}
        onClose={() => setAsk(null)}
        onConfirm={() => {
          if (ask) void run(ask.work, ask.done).then(() => setAsk(null));
        }}>
        <p>{ask?.body}</p>
      </Confirm>
    </>
  );
}

export function FamilyPage({ userId }: { userId: string }) {
  const families = useResource("families", listFamilies);
  const [selected, setSelected] = useState("");
  const family = families.data?.find((f) => f.id === selected) ?? families.data?.[0];

  return (
    <>
      <div className="row between">
        <h1>Family</h1>
        <button type="button" className="button secondary" onClick={families.reload} disabled={families.loading}>Refresh</button>
      </div>
      {families.error && <ErrorState error={families.error} retry={families.reload} />}
      {!families.data && !families.error && <Loading label="Loading family" />}
      {families.data && families.data.length > 1 && (
        <Select label="Family" value={family?.id ?? ""} onChange={setSelected} options={families.data.map((f): [string, string] => [f.id, f.name])} />
      )}
      {family && <FamilyView key={family.id} family={family} userId={userId} />}
      {families.data?.length === 0 && (
        <>
          <Empty title="You are not in a family">
            <p>Create one, or accept an invitation from someone else.</p>
          </Empty>
          <CreateFamily onCreated={families.reload} />
        </>
      )}
      {families.data && <AcceptForm title="Join a family" accept={acceptFamilyInvitation} onAccepted={families.reload} />}
    </>
  );
}

"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";

import { Badge, Confirm, ErrorState, Feedback, Loading, PolicyPath } from "../../components/ui/states.tsx";
import { useAction, useResource } from "../../hooks/use-resource.ts";
import {
  getDevice,
  listActivity,
  listDeviceSync,
  listFamilies,
  listRules,
  loadRuleBundles,
  renameDevice,
  revokeDevice,
} from "../../services/focus.ts";
import {
  activityLabel,
  changedSinceApplied,
  deviceHealth,
  formatTime,
  platformLabel,
  platformType,
  policySteps,
  scheduleSummary,
} from "../app/status.ts";

export function DeviceDetail({ deviceId, userId }: { deviceId: string; userId: string }) {
  const info = useResource(`device:${deviceId}`, async () => {
    const [device, families] = await Promise.all([getDevice(deviceId), listFamilies()]);
    return { device, families };
  }, 30_000);
  const sync = useResource(`sync:${deviceId}`, async () => (await listDeviceSync()).find((s) => s.deviceId === deviceId) ?? null, 30_000);
  const rules = useResource(`device-rules:${deviceId}`, async () =>
    (await loadRuleBundles((await listRules()).items)).filter((b) => b.assignments.some((a) => a.deviceId === deviceId)),
  );
  const activity = useResource(`device-activity:${deviceId}`, () => listActivity(10, deviceId));
  const action = useAction();
  const [name, setName] = useState<string | null>(null);
  const [revoking, setRevoking] = useState(false);

  const refresh = () => [info, sync, rules, activity].forEach((r) => r.reload());

  if (info.error && !info.data) return <ErrorState error={info.error} retry={info.reload} />;
  if (!info.data) return <Loading label="Loading device" />;

  const { device, families } = info.data;
  const family = families.find((f) => f.id === device.familyId);
  const manager = !!family && family.role !== "member";
  const canRename = device.status === "active" && (device.userId === userId || manager);
  const canRevoke = device.status === "active" && (device.familyId ? manager : device.userId === userId);
  const state = sync.data ?? undefined;
  const health = deviceHealth(device, state);

  async function rename(event: FormEvent) {
    event.preventDefault();
    if (!name?.trim()) return;
    const ok = await action.run(async () => (await renameDevice(deviceId, name.trim())).message);
    if (ok) {
      setName(null);
      info.reload();
    }
  }

  async function revoke() {
    const ok = await action.run(async () => (await revokeDevice(deviceId)).message);
    setRevoking(false);
    if (ok) refresh();
  }

  return (
    <>
      <div className="row between">
        <h1>{device.name}</h1>
        <button type="button" className="button secondary" onClick={refresh}>Refresh</button>
      </div>
      <Feedback error={action.error} message={action.message} />
      {info.error && <ErrorState error={info.error} retry={info.reload} />}

      <section className="card">
        <div className="row">
          <Badge tone={health.tone}>{health.label}</Badge>
        </div>
        <p>{health.detail}</p>
        {device.status === "active" && state && <PolicyPath steps={policySteps(state)} />}
        {sync.error && <ErrorState error={sync.error} retry={sync.reload} />}
        <dl className="facts">
          <div><dt>Current policy version</dt><dd>{state ? state.targetVersion || "None" : "Unknown"}</dd></div>
          <div><dt>Last acknowledged version</dt><dd>{state ? state.appliedVersion || "None" : "Unknown"}</dd></div>
          <div><dt>Last delivery</dt><dd>{state ? formatTime(state.lastDeliveredAt) : "Unknown"}</dd></div>
          <div><dt>Last successful sync</dt><dd>{state ? formatTime(state.lastAppliedAt) : "Unknown"}</dd></div>
          <div><dt>Last failure</dt><dd>{state ? formatTime(state.lastFailureAt, "None") : "Unknown"}</dd></div>
        </dl>
      </section>

      <section className="card">
        <h2>Device information</h2>
        <dl className="facts">
          <div><dt>Platform</dt><dd>{platformLabel(device.platform)} ({platformType(device.platform)})</dd></div>
          <div><dt>Status</dt><dd>{device.status === "active" ? "Active" : "Revoked"}</dd></div>
          <div><dt>Scope</dt><dd>{device.scope === "family" ? `Family managed: ${family?.name ?? "family"}` : "Personal"}</dd></div>
          <div><dt>App version</dt><dd>{device.appVersion ?? "Not reported"}</dd></div>
          <div><dt>Registered</dt><dd>{formatTime(device.createdAt)}</dd></div>
          <div><dt>Last seen</dt><dd>{formatTime(device.lastSeenAt)}</dd></div>
          {device.revokedAt && <div><dt>Revoked</dt><dd>{formatTime(device.revokedAt)}</dd></div>}
        </dl>
        {canRename && name === null && (
          <div className="row">
            <button type="button" className="button secondary" onClick={() => setName(device.name)}>Rename</button>
          </div>
        )}
        {name !== null && (
          <form onSubmit={rename}>
            <div className="field">
              <label htmlFor="new-name">New name</label>
              <div className="control">
                <input id="new-name" required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
              </div>
            </div>
            <div className="row">
              <button className="button" disabled={action.pending || !name.trim()}>Save name</button>
              <button type="button" className="button secondary" onClick={() => setName(null)}>Cancel</button>
            </div>
          </form>
        )}
        {canRevoke && (
          <div className="row">
            <button type="button" className="button destructive" onClick={() => setRevoking(true)}>Revoke device</button>
          </div>
        )}
      </section>

      <section className="card">
        <h2>Assigned rules</h2>
        {rules.error && <ErrorState error={rules.error} retry={rules.reload} />}
        {rules.loading && !rules.data && <Loading />}
        {rules.data?.length === 0 && <p className="muted">No rules you can see are assigned to this device.</p>}
        <ul className="list">
          {rules.data?.map(({ rule, schedules }) => (
            <li key={rule.id} className="item">
              <div className="row between">
                <Link href={`/dashboard/rules/${rule.id}`}>{rule.name}</Link>
                <Badge tone={rule.enabled ? "ok" : "idle"}>{rule.enabled ? "Active" : "Inactive"}</Badge>
              </div>
              <span className="muted">{scheduleSummary(schedules)}</span>
              {device.status === "active" && changedSinceApplied(rule.updatedAt, state) && (
                <span className="muted">Latest change is not confirmed on this device.</span>
              )}
            </li>
          ))}
        </ul>
      </section>

      <section className="card">
        <h2>Recent device activity</h2>
        {activity.error && <ErrorState error={activity.error} retry={activity.reload} />}
        {activity.loading && !activity.data && <Loading />}
        {activity.data?.items.length === 0 && <p className="muted">No activity recorded for this device.</p>}
        <ul className="list">
          {activity.data?.items.map((entry) => (
            <li key={entry.id} className="item">
              <span>{activityLabel(entry)}</span>
              <span className="muted">{formatTime(entry.occurredAt)}</span>
            </li>
          ))}
        </ul>
      </section>

      <Confirm open={revoking} title="Revoke this device?" action="Revoke device" pending={action.pending}
        onConfirm={revoke} onClose={() => setRevoking(false)}>
        <p>
          {device.name} loses access to your account. Blocking already stored on the device is not switched off instantly.
        </p>
      </Confirm>
    </>
  );
}

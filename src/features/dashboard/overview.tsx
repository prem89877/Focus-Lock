"use client";

import Link from "next/link";

import { Badge, ErrorState, Loading, QuotaList } from "../../components/ui/states.tsx";
import { useResource } from "../../hooks/use-resource.ts";
import {
  getQuota,
  getSummary,
  listActivity,
  listDevices,
  listDeviceSync,
  listFamilies,
  listPendingUnlocks,
  listRules,
} from "../../services/focus.ts";
import { activityLabel, deviceHealth, formatTime } from "../app/status.ts";

function Stat({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="card stat">
      <strong>{value}</strong>
      <span className="muted">{label}</span>
    </div>
  );
}

export function Overview() {
  const devices = useResource("dash-devices", async () => {
    const [list, sync] = await Promise.all([listDevices(), listDeviceSync()]);
    return { items: list.items, sync: new Map(sync.map((s) => [s.deviceId, s])) };
  }, 60_000);
  const rules = useResource("dash-rules", listRules);
  const summary = useResource("dash-summary", getSummary);
  const unlocks = useResource("dash-unlocks", listPendingUnlocks);
  const activity = useResource("dash-activity", () => listActivity(8));
  const quota = useResource("dash-quota", async () => {
    const [personal, families] = await Promise.all([getQuota(), listFamilies()]);
    const family = await Promise.all(families.map(async (f) => ({ family: f, quota: await getQuota(f.id) })));
    return { personal, family };
  });

  const all = [devices, rules, summary, unlocks, activity, quota];
  const refresh = () => all.forEach((resource) => resource.reload());

  const active = devices.data?.items.filter((d) => d.status === "active") ?? [];
  const states = active.map((d) => {
    const sync = devices.data?.sync.get(d.id);
    return { device: d, sync, health: deviceHealth(d, sync) };
  });
  const applied = states.filter((s) => s.health.key === "applied").length;
  const attention = states.filter((s) => s.health.key !== "applied");
  const lastSync = states
    .map((s) => s.sync?.lastAppliedAt ?? "")
    .sort()
    .at(-1);
  const activeRules = rules.data?.items.filter((r) => r.enabled) ?? [];
  const show = (value: number | string | undefined) => value ?? "…";

  return (
    <>
      <div className="row between">
        <h1>Dashboard</h1>
        <button type="button" className="button secondary" onClick={refresh} disabled={all.some((r) => r.loading)}>
          Refresh
        </button>
      </div>
      <div className="row">
        <Link className="button" href="/dashboard/devices/new">Add device</Link>
        <Link className="button" href="/dashboard/rules/new">Create blocking rule</Link>
        <Link className="button secondary" href="/dashboard/devices">View all devices</Link>
        <Link className="button secondary" href="/dashboard/rules">View all rules</Link>
      </div>

      {all.map((resource, index) => resource.error && <ErrorState key={index} error={resource.error} retry={resource.reload} />)}

      <section className="stats" aria-label="Summary">
        <Stat label="Registered devices" value={show(devices.data?.items.length)} />
        <Stat label="Active devices" value={show(devices.data && active.length)} />
        <Stat label="Active rules" value={show(rules.data && activeRules.length)} />
        <Stat label="Blocked attempts, 7 days" value={show(summary.data?.totals.blockedAttempts)} />
        <Stat label="Enforcement events, 7 days" value={show(summary.data?.totals.enforcementEvents)} />
        <Stat
          label="Pending unlock requests"
          value={show(unlocks.data && `${unlocks.data.items.length}${unlocks.data.hasMore ? "+" : ""}`)}
        />
        <Stat label="Devices with latest policy" value={show(devices.data && `${applied} of ${active.length}`)} />
      </section>

      <div className="grid">
        <section className="card">
          <h2>Focus overview</h2>
          {devices.loading && !devices.data ? (
            <Loading />
          ) : devices.data && (
            <>
              <p>
                {active.length === 0 ? (
                  <Badge tone="idle">No active devices</Badge>
                ) : applied === active.length ? (
                  <Badge tone="ok">Latest policy applied on all active devices</Badge>
                ) : (
                  <Badge tone="warn">
                    Confirmed on {applied} of {active.length} active devices
                  </Badge>
                )}
              </p>
              <p className="muted">Last successful sync: {formatTime(lastSync, "None reported")}</p>
              <p className="muted">
                Saving a rule does not block anything by itself. A device must receive and apply the new policy.
              </p>
              {activeRules.length > 0 && (
                <p className="muted">Active rules: {activeRules.slice(0, 5).map((r) => r.name).join(", ")}
                  {activeRules.length > 5 && ` and ${activeRules.length - 5} more`}</p>
              )}
              <h2>Needs attention</h2>
              {attention.length === 0 ? (
                <p className="muted">Nothing to report.</p>
              ) : (
                <ul className="list">
                  {attention.map(({ device, health }) => (
                    <li key={device.id} className="item">
                      <div className="row between">
                        <Link href={`/dashboard/devices/${device.id}`}>{device.name}</Link>
                        <Badge tone={health.tone}>{health.label}</Badge>
                      </div>
                      <span className="muted">{health.detail}</span>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </section>

        <section className="card">
          <h2>Recent activity</h2>
          {activity.loading && !activity.data ? (
            <Loading />
          ) : activity.data?.items.length === 0 ? (
            <p className="muted">No activity recorded yet.</p>
          ) : (
            <ul className="list">
              {activity.data?.items.map((entry) => (
                <li key={entry.id} className="item">
                  <span>{activityLabel(entry)}</span>
                  <span className="muted">{formatTime(entry.occurredAt)}</span>
                </li>
              ))}
            </ul>
          )}
          <Link href="/dashboard/activity">Activity Logs (coming later)</Link>
        </section>

        <section className="card">
          <h2>Plan usage</h2>
          {quota.loading && !quota.data && <Loading />}
          {quota.data && <QuotaList quotas={quota.data.personal} />}
          {quota.data?.family.map(({ family, quota: rows }) => (
            <div key={family.id}>
              <h2>{family.name}</h2>
              <QuotaList quotas={rows} resources={["family_devices", "family_rules"]} />
            </div>
          ))}
        </section>
      </div>
    </>
  );
}

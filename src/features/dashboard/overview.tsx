"use client";

import Link from "next/link";

import { Badge, ErrorState, Loading, QuotaList } from "../../components/ui/states.tsx";
import { useResource } from "../../hooks/use-resource.ts";
import {
  getQuota,
  listActivity,
  listDevices,
  listDeviceSync,
  listFamilies,
  listPendingUnlocks,
  listRules,
} from "../../services/focus.ts";
import { getStats } from "../../services/insights.ts";
import { BlockingChart } from "../analytics/blocking-chart.tsx";
import { describeActivity, hasEvents, metric } from "../app/insights.ts";
import { deviceHealth, formatTime } from "../app/status.ts";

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
  const summary = useResource("dash-summary", () => getStats());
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
  // The default range is the last 7 UTC days, so its last row is today.
  const todayStats = summary.data?.days.at(-1);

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
        <Stat label="Registered devices" value={metric(devices.data?.items.length, devices.error)} />
        <Stat label="Active devices" value={metric(devices.data && active.length, devices.error)} />
        <Stat label="Active rules" value={metric(rules.data && activeRules.length, rules.error)} />
        <Stat label="Blocked attempts today (UTC)" value={metric(todayStats?.blockedAttempts, summary.error)} />
        <Stat label="Enforcement events today (UTC)" value={metric(todayStats?.enforcementEvents, summary.error)} />
        <Stat label="Blocked attempts, 7 days" value={metric(summary.data?.totals.blockedAttempts, summary.error)} />
        <Stat label="Enforcement events, 7 days" value={metric(summary.data?.totals.enforcementEvents, summary.error)} />
        <Stat
          label="Pending unlock requests"
          value={metric(unlocks.data && `${unlocks.data.items.length}${unlocks.data.hasMore ? "+" : ""}`, unlocks.error)}
        />
        <Stat label="Devices with latest policy" value={metric(devices.data && `${applied} of ${active.length}`, devices.error)} />
      </section>

      <p className="muted">Blocked and enforcement numbers are your own activity, personal and family combined.</p>

      <section className="card">
        <h2>Last 7 days</h2>
        {!summary.data && !summary.error && <Loading />}
        {summary.error && !summary.data && <p className="muted">Statistics are unavailable.</p>}
        {summary.data &&
          (hasEvents(summary.data.totals) ? (
            <BlockingChart days={summary.data.days} grouping="day" />
          ) : (
            <p className="muted">No usage statistics were recorded in the last 7 days.</p>
          ))}
        <Link href="/dashboard/analytics">Open analytics</Link>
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
                  <span>{describeActivity(entry)}</span>
                  <span className="muted">{formatTime(entry.occurredAt)}</span>
                </li>
              ))}
            </ul>
          )}
          <Link href="/dashboard/activity">View all activity</Link>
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

"use client";

import Link from "next/link";
import { useState } from "react";

import { Badge, Empty, ErrorState, Loading, PolicyPath, Select } from "../../components/ui/states.tsx";
import { useResource } from "../../hooks/use-resource.ts";
import { listDevices, listDeviceSync, listFamilies, listRules, type Family } from "../../services/focus.ts";
import { getDeviceStats, getFamilyStats, getStats, getSyncReport, getUnlockStats, query } from "../../services/insights.ts";
import { hasEvents, metric, ownDevices, presetRange, rangeError, scopeParams, type Grouping, type Range } from "../app/insights.ts";
import { deviceHealth, formatTime, policySteps } from "../app/status.ts";
import { BlockingChart } from "./blocking-chart.tsx";
import { RangePicker } from "./range-picker.tsx";

function Stat({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="card stat">
      <strong>{value}</strong>
      <span className="muted">{label}</span>
    </div>
  );
}

const SCOPE_NAMES: Record<string, string> = {
  personal: "Personal",
  family: "Family (your own devices only)",
  "": "All your activity, personal and family combined",
};

export function AnalyticsPage() {
  const [range, setRange] = useState<Range>(() => presetRange("7"));
  const [scope, setScope] = useState("personal");
  const [familyId, setFamilyId] = useState("");
  const [deviceId, setDeviceId] = useState("");
  const [grouping, setGrouping] = useState<Grouping>("day");
  const error = rangeError(range);
  const dates = { from: range.from, to: range.to };
  const params = { ...dates, ...scopeParams(scope, familyId), deviceId };
  const key = error ? "invalid" : query(params);

  // Nothing is requested while the dates are invalid.
  const when = <T,>(load: () => Promise<T>) => () => (error ? Promise.resolve(undefined) : load());
  const summary = useResource(`an-summary${key}`, when(() => getStats(params)));
  const perDevice = useResource(`an-devices${key}`, when(() => getDeviceStats(params)));
  const unlocks = useResource(`an-unlocks${key}`, when(() => getUnlockStats(params)));
  const sync = useResource(`an-sync${error ? "invalid" : query({ ...dates, deviceId })}`, when(() => getSyncReport({ ...dates, deviceId })));
  const lists = useResource("an-lists", async () => {
    const [devices, own, rules, families] = await Promise.all([listDevices(), listDeviceSync(), listRules(), listFamilies()]);
    // Family owners and admins are also sent members’ devices. This page counts only your own.
    return { devices: ownDevices(devices.items, own), rules: rules.items, families };
  });

  const all = [summary, perDevice, unlocks, sync, lists];
  const totals = summary.data?.totals;
  const inScope = (item: { scope: string; familyId: string | null }) =>
    (!scope || item.scope === scope) && (!familyId || scope === "personal" || item.familyId === familyId);
  const rules = lists.data?.rules.filter((r) => r.enabled && inScope(r));
  const devices = lists.data?.devices.filter(inScope);
  const managed = lists.data?.families.filter((f) => f.role !== "member") ?? [];

  return (
    <>
      <div className="row between">
        <h1>Analytics</h1>
        <div className="row">
          <Link className="button secondary" href="/dashboard/activity">Activity logs</Link>
          <button type="button" className="button secondary" onClick={() => all.forEach((r) => r.reload())} disabled={all.some((r) => r.loading)}>
            Refresh
          </button>
        </div>
      </div>
      <div className="filters">
        <RangePicker value={range} error={error} onChange={setRange} />
        <Select
          label="Scope"
          value={scope}
          onChange={(value) => { setScope(value); if (value === "personal") setFamilyId(""); }}
          options={[["personal", "Personal"], ["family", "Family, my devices"], ["", "All my activity"]]}
        />
        {scope !== "personal" && (lists.data?.families.length ?? 0) > 0 && (
          <Select label="Family" value={familyId} onChange={setFamilyId} options={[["", "Any family"], ...lists.data!.families.map((f): [string, string] => [f.id, f.name])]} />
        )}
        <Select label="Device" value={deviceId} onChange={setDeviceId} options={[["", "All devices"], ...(lists.data?.devices ?? []).map((d): [string, string] => [d.id, d.name])]} />
        <Select label="Group chart by" value={grouping} onChange={(v) => setGrouping(v as Grouping)} options={[["day", "Day"], ["week", "Week"], ["month", "Month"]]} />
      </div>
      {error && <p className="notice error" role="alert">{error}</p>}
      {all.map((resource, index) => resource.error && <ErrorState key={index} error={resource.error} retry={resource.reload} />)}

      {!error && (
        <>
          <p className="muted">
            Showing: {SCOPE_NAMES[scope]}. Days are UTC and an event counts on the day the server received it. A zero means no
            report was received, which can also happen when a device is offline or cannot report.
          </p>
          <section className="stats" aria-label="Totals for the selected dates">
            <Stat label="Blocked attempts" value={metric(totals?.blockedAttempts, summary.error)} />
            <Stat label="Device-reported enforcement" value={metric(totals?.enforcementEvents, summary.error)} />
            <Stat label="Approved unlocks" value={metric(totals?.approvedUnlocks, summary.error)} />
            <Stat label="Emergency unlocks" value={metric(totals?.emergencyUnlocks, summary.error)} />
            <Stat label="Active rules visible to you now" value={metric(rules?.length, lists.error)} />
            <Stat label="Your active devices now" value={metric(devices?.filter((d) => d.status === "active").length, lists.error)} />
          </section>

          <section className="card">
            <h2>Blocking activity</h2>
            {!summary.data && !summary.error && <Loading label="Loading statistics" />}
            {summary.error && !summary.data && <p className="muted">Statistics are unavailable.</p>}
            {summary.data &&
              (hasEvents(summary.data.totals) ? (
                <BlockingChart days={summary.data.days} grouping={grouping} />
              ) : (
                <p className="muted">No usage statistics were recorded for these dates.</p>
              ))}
          </section>

          <div className="grid">
            <section className="card">
              <h2>By device</h2>
              {!perDevice.data && !perDevice.error && <Loading />}
              {perDevice.data?.devices.length === 0 && <p className="muted">No device statistics for these dates.</p>}
              <ul className="list">
                {perDevice.data?.devices.map((d) => (
                  <li key={d.deviceId} className="item">
                    <strong className="wrap">{d.name ?? "Device not available"}</strong>
                    <span>
                      {d.blockedAttempts} attempts, {d.enforcementEvents} enforcement events, {d.approvedUnlocks} unlocks
                    </span>
                  </li>
                ))}
              </ul>
            </section>

            <section className="card">
              <h2>Unlock requests</h2>
              {!unlocks.data && !unlocks.error && <Loading />}
              {unlocks.data && (
                <>
                  <dl className="facts">
                    {(
                      [
                        ["Requested", unlocks.data.requested],
                        ["Approved", unlocks.data.approved],
                        ["Rejected", unlocks.data.rejected],
                        ["Cancelled", unlocks.data.cancelled],
                        ["Emergency requested", unlocks.data.emergencyRequested],
                        ["Emergency approved", unlocks.data.emergencyApproved],
                        ["Cooldown approved", unlocks.data.cooldownApproved],
                      ] as const
                    ).map(([label, value]) => (
                      <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
                    ))}
                  </dl>
                  <p className="muted">Grouped by the day requested. The totals above count approvals on the day approved.</p>
                </>
              )}
              <Link href="/dashboard/unlock-requests">Unlock history</Link>
            </section>
          </div>

          <section className="card">
            <h2>Device protection</h2>
            <p className="muted">
              Your own devices, not filtered by scope. Device status is current; the report counts follow the selected dates. A
              saved rule or generated policy does not mean a device is protected.
            </p>
            {!sync.data && !sync.error && <Loading />}
            {sync.data && (
              <>
                <dl className="facts">
                  <div><dt>Policies generated</dt><dd>{sync.data.events.policiesPublished}</dd></div>
                  <div><dt>Applied reports</dt><dd>{sync.data.events.appliedReports}</dd></div>
                  <div><dt>Failed reports</dt><dd>{sync.data.events.failedReports}</dd></div>
                  <div><dt>Generation failures</dt><dd>{sync.data.events.policyGenerationFailures}</dd></div>
                </dl>
                {sync.data.devices.items.length === 0 && <p className="muted">No devices registered.</p>}
                {sync.data.devices.hasMore && <p className="notice">Only the first 100 devices are listed.</p>}
                <ul className="list">
                  {sync.data.devices.items.map((d) => {
                    const health = deviceHealth(d, d);
                    return (
                      <li key={d.deviceId} className="item">
                        <div className="row between">
                          <Link className="wrap" href={`/dashboard/devices/${d.deviceId}`}>{d.name}</Link>
                          <Badge tone={health.tone}>{health.label}</Badge>
                        </div>
                        <span className="muted">{health.detail}</span>
                        <span className="muted">
                          Last seen: {formatTime(d.lastSeenAt)}. Last applied: {formatTime(d.lastAppliedAt)}.
                          {d.lastFailureAt && ` Last failure: ${formatTime(d.lastFailureAt)}.`}
                        </span>
                        {d.status === "active" && <PolicyPath steps={policySteps(d)} />}
                      </li>
                    );
                  })}
                </ul>
              </>
            )}
          </section>
        </>
      )}

      {!error && managed.length > 0 && <FamilyTotals families={managed} from={range.from} to={range.to} />}
    </>
  );
}

/** Owner and admin view: the backend returns one total per member, never their activity records. */
function FamilyTotals({ families, from, to }: { families: Family[]; from: string; to: string }) {
  const [selected, setSelected] = useState(families[0]!.id);
  const stats = useResource(`an-family:${selected}:${from}:${to}`, () => getFamilyStats(selected, { from, to }));
  return (
    <section className="card">
      <h2>Family totals</h2>
      <p className="muted">
        Family-scoped numbers for active members, including your own. Shown separately from the totals above so nothing is
        counted twice.
      </p>
      {families.length > 1 && (
        <Select label="Family" value={selected} onChange={setSelected} options={families.map((f): [string, string] => [f.id, f.name])} />
      )}
      {stats.error && <ErrorState error={stats.error} retry={stats.reload} />}
      {!stats.data && !stats.error && <Loading />}
      {stats.data?.members.length === 0 && (
        <Empty title="No family members">
          <p>Totals appear once members are active.</p>
        </Empty>
      )}
      {stats.data && stats.data.members.length > 0 && (
        <div className="scroll">
          <table className="data">
            <thead>
              <tr><th scope="col">Member</th><th scope="col">Attempts</th><th scope="col">Enforced</th><th scope="col">Unlocks</th></tr>
            </thead>
            <tbody>
              {stats.data.members.map((m) => (
                <tr key={m.userId}>
                  <th scope="row">{m.displayName ?? "Member"}</th>
                  <td>{m.blockedAttempts}</td>
                  <td>{m.enforcementEvents}</td>
                  <td>{m.approvedUnlocks}</td>
                </tr>
              ))}
              <tr>
                <th scope="row">Total</th>
                <td>{stats.data.totals.blockedAttempts}</td>
                <td>{stats.data.totals.enforcementEvents}</td>
                <td>{stats.data.totals.approvedUnlocks}</td>
              </tr>
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

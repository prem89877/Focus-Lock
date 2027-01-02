"use client";

import Link from "next/link";
import { useState } from "react";

import { Badge, Empty, ErrorState, Loading, Select } from "../../components/ui/states.tsx";
import { useResource } from "../../hooks/use-resource.ts";
import { listUnlocks } from "../../services/family.ts";
import { listDevices, listDeviceSync, listRules } from "../../services/focus.ts";
import { approvalNeeded, modeLabel, statusView } from "../app/family-status.ts";
import { deviceHealth, formatTime } from "../app/status.ts";

const SIZE = 10;
const FILTERS: [string, string][] = [
  ["", "All requests"],
  ["pending", "Awaiting approval"],
  ["cooling_down", "Cooling down"],
  ["approved", "Approved"],
  ["rejected", "Rejected"],
  ["expired", "Expired"],
  ["cancelled", "Cancelled"],
  ["revoked", "Revoked"],
];

export function UnlockList() {
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(0);
  const unlocks = useResource(`unlocks-${status}-${page}`, () => listUnlocks(status, page * SIZE, SIZE), 30_000);
  const names = useResource("unlock-names", async () => {
    const [devices, rules, sync] = await Promise.all([listDevices(), listRules(), listDeviceSync()]);
    const syncMap = new Map(sync.map((s) => [s.deviceId, s]));
    return {
      devices: new Map(devices.items.map((d) => [d.id, { name: d.name, health: deviceHealth(d, syncMap.get(d.id)) }])),
      rules: new Map(rules.items.map((r) => [r.id, r.name])),
    };
  }, 60_000);

  return (
    <>
      <div className="row between">
        <h1>Unlock requests</h1>
        <div className="row">
          <button type="button" className="button secondary" onClick={() => { unlocks.reload(); names.reload(); }} disabled={unlocks.loading}>Refresh</button>
          <Link className="button" href="/dashboard/unlock-requests/new">Request unlock</Link>
        </div>
      </div>
      <p className="muted">
        Cooldown makes you wait 30 minutes before an unlock. An emergency unlock lasts 15 minutes, once per day (UTC), and is
        checked by the server when you ask.
      </p>
      <Select label="Show" value={status} onChange={(value) => { setStatus(value); setPage(0); }} options={FILTERS} />
      {status && <p className="muted">Filtering uses the stored status, so a just-expired request can show as Expired here.</p>}
      {unlocks.error && <ErrorState error={unlocks.error} retry={unlocks.reload} />}
      {names.error && <ErrorState error={names.error} retry={names.reload} />}
      {!unlocks.data && !unlocks.error && <Loading label="Loading requests" />}
      {unlocks.data?.items.length === 0 && (
        <Empty title="No unlock requests">
          <p>Requests you make appear here with their decision and device result.</p>
        </Empty>
      )}
      <ul className="list">
        {unlocks.data?.items.map((unlock) => {
          const view = statusView(unlock.status);
          const device = names.data?.devices.get(unlock.deviceId);
          return (
            <li key={unlock.requestId} className="item">
              <div className="row between">
                <strong>{names.data?.rules.get(unlock.ruleId) ?? "Rule"}</strong>
                <Badge tone={view.tone}>{view.label}</Badge>
              </div>
              <dl className="facts">
                <div><dt>Type</dt><dd>{unlock.type === "emergency" ? "Emergency" : modeLabel(unlock.mode)}</dd></div>
                <div><dt>Device</dt><dd>{device ? `${device.name} (${device.health.label})` : "Not available"}</dd></div>
                <div><dt>Approval</dt><dd>{approvalNeeded(unlock.approvalType)}</dd></div>
                <div><dt>Requested</dt><dd>{formatTime(unlock.requestedAt)}</dd></div>
                <div><dt>Activated</dt><dd>{formatTime(unlock.approvedAt, "Not activated")}</dd></div>
                <div><dt>Expires</dt><dd>{formatTime(unlock.expiresAt, "Not set")}</dd></div>
              </dl>
              <Link className="button secondary" href={`/dashboard/unlock-requests/${unlock.requestId}`}>View details</Link>
            </li>
          );
        })}
      </ul>
      {(page > 0 || unlocks.data?.hasMore) && (
        <nav className="row between" aria-label="Pages">
          <button type="button" className="button secondary" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</button>
          <span>Page {page + 1}</span>
          <button type="button" className="button secondary" disabled={!unlocks.data?.hasMore} onClick={() => setPage(page + 1)}>Next</button>
        </nav>
      )}
    </>
  );
}

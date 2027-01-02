"use client";

import Link from "next/link";
import { useState } from "react";

import { Badge, Empty, ErrorState, Loading, Pager, QuotaList, Select } from "../../components/ui/states.tsx";
import { useResource } from "../../hooks/use-resource.ts";
import { getQuota, listDevices, listDeviceSync, listFamilies, loadRuleBundles, listRules, type Device } from "../../services/focus.ts";
import {
  deviceHealth,
  filterDevices,
  formatTime,
  paginate,
  platformLabel,
  PLATFORMS,
  platformType,
  type DeviceFilter,
} from "../app/status.ts";

const START: DeviceFilter = { search: "", platform: "", status: "", scope: "", sort: "newest" };

export function DeviceList() {
  const devices = useResource("devices", async () => {
    const [list, sync] = await Promise.all([listDevices(), listDeviceSync()]);
    return { ...list, sync: new Map(sync.map((s) => [s.deviceId, s])) };
  }, 60_000);
  // There is no device-to-rules endpoint, so counts come from each rule's assignments.
  const counts = useResource("device-rule-counts", async () => {
    const bundles = await loadRuleBundles((await listRules()).items);
    const map = new Map<string, number>();
    bundles.forEach((b) => b.assignments.forEach((a) => map.set(a.deviceId, (map.get(a.deviceId) ?? 0) + 1)));
    return map;
  });
  const quota = useResource("devices-quota", async () => {
    const [personal, families] = await Promise.all([getQuota(), listFamilies()]);
    const family = await Promise.all(families.map(async (f) => ({ family: f, quota: await getQuota(f.id) })));
    return { personal, family };
  });
  const [filter, setFilter] = useState(START);
  const [page, setPage] = useState(1);
  const change = (key: keyof DeviceFilter) => (value: string) => {
    setFilter((old) => ({ ...old, [key]: value }));
    setPage(1);
  };

  const health = (d: Device) => deviceHealth(d, devices.data?.sync.get(d.id));
  const view = paginate(filterDevices(devices.data?.items ?? [], filter, health), page);

  return (
    <>
      <div className="row between">
        <h1>Devices</h1>
        <div className="row">
          <button type="button" className="button secondary" onClick={() => { devices.reload(); counts.reload(); quota.reload(); }}>
            Refresh
          </button>
          <Link className="button" href="/dashboard/devices/new">Add device</Link>
        </div>
      </div>

      {quota.error && <ErrorState error={quota.error} retry={quota.reload} />}
      {quota.data && (
        <div className="grid">
          <section className="card">
            <h2>Personal quota</h2>
            <QuotaList quotas={quota.data.personal} resources={["personal_devices"]} />
          </section>
          {quota.data.family.map(({ family, quota: rows }) => (
            <section className="card" key={family.id}>
              <h2>{family.name}</h2>
              <QuotaList quotas={rows} resources={["family_devices"]} />
            </section>
          ))}
        </div>
      )}

      <div className="filters">
        <label className="select">
          <span>Search by name</span>
          <input type="search" value={filter.search} onChange={(e) => change("search")(e.target.value)} />
        </label>
        <Select label="Platform" value={filter.platform} onChange={change("platform")}
          options={[["", "All platforms"], ...Object.entries(PLATFORMS).map(([code, p]): [string, string] => [code, p.label])]} />
        <Select label="Status" value={filter.status} onChange={change("status")}
          options={[["", "Any status"], ["active", "Active"], ["revoked", "Revoked"], ["applied", "Policy applied"],
            ["pending", "Policy pending"], ["no_policy", "Generation pending"], ["failed", "Failed"], ["stale", "Sync overdue"], ["unknown", "Unknown"]]} />
        <Select label="Scope" value={filter.scope} onChange={change("scope")}
          options={[["", "All scopes"], ["personal", "Personal"], ["family", "Family managed"]]} />
        <Select label="Sort by" value={filter.sort} onChange={change("sort")}
          options={[["newest", "Newest"], ["oldest", "Oldest"], ["name", "Name"], ["seen", "Last seen"]]} />
      </div>

      {devices.error && <ErrorState error={devices.error} retry={devices.reload} />}
      {devices.loading && !devices.data && <Loading label="Loading devices" />}
      {devices.data?.truncated && <p className="notice">Only the first 2000 devices are shown.</p>}
      {devices.data && view.total === 0 && (
        <Empty title={devices.data.items.length ? "No devices match these filters" : "No devices yet"}>
          {devices.data.items.length === 0 && <Link className="button" href="/dashboard/devices/new">Add your first device</Link>}
        </Empty>
      )}
      <ul className="list">
        {view.items.map((device) => {
          const state = health(device);
          const sync = devices.data?.sync.get(device.id);
          return (
            <li key={device.id} className="item">
              <div className="row between">
                <h2><Link href={`/dashboard/devices/${device.id}`}>{device.name}</Link></h2>
                <div className="row">
                  <Badge tone={device.status === "active" ? "ok" : "idle"}>{device.status === "active" ? "Active" : "Revoked"}</Badge>
                  <Badge tone={state.tone}>{state.label}</Badge>
                </div>
              </div>
              <dl className="facts">
                <div><dt>Platform</dt><dd>{platformLabel(device.platform)}</dd></div>
                <div><dt>Type</dt><dd>{platformType(device.platform)}</dd></div>
                <div><dt>Scope</dt><dd>{device.scope === "family" ? "Family managed" : "Personal"}</dd></div>
                <div><dt>Registered</dt><dd>{formatTime(device.createdAt)}</dd></div>
                <div><dt>Last sync</dt><dd>{sync ? formatTime(sync.lastAppliedAt, "None reported") : "Unknown"}</dd></div>
                <div><dt>Assigned rules</dt><dd>{counts.data ? (counts.data.get(device.id) ?? 0) : counts.error ? "Unavailable" : "…"}</dd></div>
              </dl>
            </li>
          );
        })}
      </ul>
      <Pager page={view.page} pages={view.pages} total={view.total} onPage={setPage} />
    </>
  );
}

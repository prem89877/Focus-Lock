"use client";

import { useState } from "react";

import { Badge, Empty, ErrorState, Loading, Select } from "../../components/ui/states.tsx";
import { useResource } from "../../hooks/use-resource.ts";
import { listDevices, listFamilies, listRules } from "../../services/focus.ts";
import { listActivityPage, query } from "../../services/insights.ts";
import { RangePicker } from "../analytics/range-picker.tsx";
import {
  activityOutcome,
  CATEGORY_LABELS,
  categoryLabel,
  describeActivity,
  presetRange,
  rangeError,
  scopeParams,
  type Range,
} from "../app/insights.ts";
import { formatTime } from "../app/status.ts";

const SIZE = 20;
/** The backend accepts offsets up to 10000. */
const LAST_PAGE = 10_000 / SIZE;
const START = { category: "", deviceId: "", scope: "", familyId: "", sort: "desc" };

export function ActivityList() {
  const [filters, setFilters] = useState(START);
  const [range, setRange] = useState<Range>(() => presetRange("all"));
  const [page, setPage] = useState(0);
  const error = range.preset === "all" ? null : rangeError(range);
  const params = {
    category: filters.category,
    deviceId: filters.deviceId,
    ...scopeParams(filters.scope, filters.familyId),
    from: range.from,
    to: range.to,
    sort: filters.sort,
    limit: SIZE,
    offset: page * SIZE,
  };
  const activity = useResource(error ? "activity-invalid" : `activity${query(params)}`, () =>
    error ? Promise.resolve(undefined) : listActivityPage(params),
  );
  // Names only. A record whose device or rule is gone keeps a neutral label.
  const names = useResource("activity-names", async () => {
    const [devices, rules, families] = await Promise.all([listDevices(), listRules(), listFamilies()]);
    return {
      devices: new Map(devices.items.map((d) => [d.id, d.name])),
      rules: new Map(rules.items.map((r) => [r.id, r.name])),
      families: new Map(families.map((f) => [f.id, f.name])),
    };
  });

  const set = (patch: Partial<typeof START>) => {
    setFilters((old) => ({ ...old, ...patch }));
    setPage(0);
  };
  const clear = () => {
    setFilters(START);
    setRange(presetRange("all"));
    setPage(0);
  };
  const options = (all: string, map: Map<string, string> | undefined): [string, string][] => [["", all], ...(map ?? [])];
  const items = error ? undefined : activity.data?.items;

  return (
    <>
      <div className="row between">
        <h1>Activity logs</h1>
        <button type="button" className="button secondary" onClick={() => { activity.reload(); names.reload(); }} disabled={activity.loading}>
          Refresh
        </button>
      </div>
      <p className="muted">
        Your own FocusLock events. Activity is kept for 90 days and the server removes older records. Times are shown in your
        local time; date filters use UTC days.
      </p>
      <div className="filters">
        <Select
          label="Category"
          value={filters.category}
          onChange={(category) => set({ category })}
          options={[["", "All categories"], ...Object.entries(CATEGORY_LABELS)]}
        />
        <Select label="Device" value={filters.deviceId} onChange={(deviceId) => set({ deviceId })} options={options("All devices", names.data?.devices)} />
        <Select
          label="Scope"
          value={filters.scope}
          onChange={(scope) => set({ scope, familyId: scope === "personal" ? "" : filters.familyId })}
          options={[["", "Personal and family"], ["personal", "Personal"], ["family", "Family"]]}
        />
        {filters.scope !== "personal" && (names.data?.families.size ?? 0) > 0 && (
          <Select label="Family" value={filters.familyId} onChange={(familyId) => set({ familyId })} options={options("Any family", names.data?.families)} />
        )}
        <RangePicker value={range} error={error} allowAll onChange={(next) => { setRange(next); setPage(0); }} />
        <Select label="Order" value={filters.sort} onChange={(sort) => set({ sort })} options={[["desc", "Newest first"], ["asc", "Oldest first"]]} />
      </div>
      {error && <p className="notice error" role="alert">{error}</p>}
      {names.error && <ErrorState error={names.error} retry={names.reload} />}
      {activity.error && <ErrorState error={activity.error} retry={activity.reload} />}
      {!error && !activity.error && activity.loading && !items && <Loading label="Loading activity" />}
      {items?.length === 0 && (
        <Empty title={page ? "No more activity" : "No activity found"}>
          <p>Nothing is recorded for these filters.</p>
          <button type="button" className="button secondary" onClick={clear}>Clear filters</button>
        </Empty>
      )}
      <ul className="list" aria-busy={activity.loading}>
        {items?.map((entry) => {
          const outcome = activityOutcome(entry);
          const device = entry.deviceId ? (names.data?.devices.get(entry.deviceId) ?? "Device not available") : "No device";
          return (
            <li key={entry.id} className="item">
              <div className="row between">
                <strong className="wrap">{describeActivity(entry)}</strong>
                {outcome && <Badge tone={outcome.tone}>{outcome.label}</Badge>}
              </div>
              <span className="muted">
                {categoryLabel(entry.category)}, {device}, <time dateTime={entry.occurredAt}>{formatTime(entry.occurredAt, "Unknown time")}</time>
              </span>
              <details>
                <summary>Details</summary>
                <dl className="facts">
                  <div><dt>Event type</dt><dd className="wrap">{entry.event}</dd></div>
                  <div><dt>Recorded by server</dt><dd>{formatTime(entry.occurredAt, "Unknown time")}</dd></div>
                  <div><dt>Device</dt><dd>{device}</dd></div>
                  {entry.ruleId && <div><dt>Rule</dt><dd>{names.data?.rules.get(entry.ruleId) ?? "Rule not available"}</dd></div>}
                  <div><dt>Scope</dt><dd>{entry.familyId ? `Family: ${names.data?.families.get(entry.familyId) ?? "not available"}` : "Personal"}</dd></div>
                  {entry.domain && <div><dt>Listed domain</dt><dd className="wrap">{entry.domain}</dd></div>}
                </dl>
              </details>
            </li>
          );
        })}
      </ul>
      {!error && (page > 0 || activity.data?.hasMore) && (
        <nav className="row between" aria-label="Pages">
          <button type="button" className="button secondary" disabled={page === 0 || activity.loading} onClick={() => setPage(page - 1)}>
            Previous
          </button>
          <span>Page {page + 1}</span>
          <button type="button" className="button secondary" disabled={!activity.data?.hasMore || page >= LAST_PAGE || activity.loading} onClick={() => setPage(page + 1)}>
            Next
          </button>
        </nav>
      )}
    </>
  );
}

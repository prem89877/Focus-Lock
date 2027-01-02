"use client";

import Link from "next/link";
import { useState } from "react";

import { Badge, Confirm, Empty, ErrorState, Feedback, Loading, Pager, QuotaList, Select } from "../../components/ui/states.tsx";
import { useAction, useResource } from "../../hooks/use-resource.ts";
import {
  deleteRule,
  getQuota,
  listCategories,
  listFamilies,
  listRules,
  listTargets,
  loadRuleBundles,
  updateRule,
  type Rule,
} from "../../services/focus.ts";
import { canManage, filterRules, formatTime, paginate, scheduleSummary, targetLabel, type RuleFilter } from "../app/status.ts";

const START: RuleFilter = { search: "", status: "", scope: "", type: "", sort: "newest" };

export function RuleList() {
  const rules = useResource("rules", async () => {
    const [list, families, categories] = await Promise.all([listRules(), listFamilies(), listCategories()]);
    return { ...list, families, categories: new Map(categories.items.map((c) => [c.id, c.name])) };
  });
  const quota = useResource("rules-quota", async () => {
    const [personal, families] = await Promise.all([getQuota(), listFamilies()]);
    const family = await Promise.all(families.map(async (f) => ({ family: f, quota: await getQuota(f.id) })));
    return { personal, family };
  });
  const [filter, setFilter] = useState(START);
  const [page, setPage] = useState(1);
  const change = (key: keyof RuleFilter) => (value: string) => {
    setFilter((old) => ({ ...old, [key]: value }));
    setPage(1);
  };
  // Target types need one request per rule, so they are loaded only when that filter is used.
  const revisions = rules.data?.items.map((r) => `${r.id}.${r.revision}`).join() ?? "";
  const types = useResource(`rule-types:${filter.type ? revisions : ""}`, async () => {
    if (!filter.type || !rules.data) return undefined;
    const map = new Map<string, Set<string>>();
    for (const rule of rules.data.items) map.set(rule.id, new Set((await listTargets(rule.id)).map((t) => t.type)));
    return map;
  });

  const waitingForTypes = !!filter.type && !types.data;
  const view = paginate(waitingForTypes ? [] : filterRules(rules.data?.items ?? [], filter, types.data), page);
  const visible = view.items.map((r) => `${r.id}.${r.revision}.${r.updatedAt}`).join();
  const details = useResource(`rule-details:${visible}`, async () => new Map((await loadRuleBundles(view.items)).map((b) => [b.rule.id, b])));

  const action = useAction();
  const [confirm, setConfirm] = useState<{ kind: "delete" | "deactivate"; rule: Rule } | null>(null);
  const reload = () => { rules.reload(); quota.reload(); details.reload(); };

  async function toggle(rule: Rule) {
    const ok = await action.run(async () => {
      await updateRule(rule.id, { enabled: !rule.enabled });
      return `${rule.name} ${rule.enabled ? "deactivated" : "activated"}. Devices change only after they sync.`;
    });
    setConfirm(null);
    if (ok) reload();
  }

  async function remove(rule: Rule) {
    // The list is reloaded only on success, so a failed delete leaves the rule in place.
    const ok = await action.run(async () => (await deleteRule(rule.id)).message);
    setConfirm(null);
    if (ok) reload();
  }

  return (
    <>
      <div className="row between">
        <h1>Blocking rules</h1>
        <div className="row">
          <button type="button" className="button secondary" onClick={reload}>Refresh</button>
          <Link className="button" href="/dashboard/rules/new">Create rule</Link>
        </div>
      </div>

      {quota.error && <ErrorState error={quota.error} retry={quota.reload} />}
      {quota.data && (
        <div className="grid">
          <section className="card">
            <h2>Personal quota</h2>
            <QuotaList quotas={quota.data.personal} resources={["personal_rules"]} />
          </section>
          {quota.data.family.map(({ family, quota: rows }) => (
            <section className="card" key={family.id}>
              <h2>{family.name}</h2>
              <QuotaList quotas={rows} resources={["family_rules"]} />
            </section>
          ))}
        </div>
      )}

      <div className="filters">
        <label className="select">
          <span>Search by name</span>
          <input type="search" value={filter.search} onChange={(e) => change("search")(e.target.value)} />
        </label>
        <Select label="Status" value={filter.status} onChange={change("status")}
          options={[["", "Any status"], ["active", "Active"], ["inactive", "Inactive"]]} />
        <Select label="Scope" value={filter.scope} onChange={change("scope")}
          options={[["", "All scopes"], ["personal", "Personal"], ["family", "Family"]]} />
        <Select label="Rule type" value={filter.type} onChange={change("type")}
          options={[["", "All types"], ["domain", "Websites"], ["app", "Applications"], ["category", "Categories"], ["ios_selection", "iOS selections"]]} />
        <Select label="Sort by" value={filter.sort} onChange={change("sort")}
          options={[["newest", "Newest"], ["oldest", "Oldest"], ["modified", "Last modified"], ["name", "Name"]]} />
      </div>

      <Feedback error={action.error} message={action.message} />
      {rules.error && <ErrorState error={rules.error} retry={rules.reload} />}
      {types.error && <ErrorState error={types.error} retry={types.reload} />}
      {((rules.loading && !rules.data) || (waitingForTypes && !types.error)) && <Loading label="Loading rules" />}
      {rules.data?.truncated && <p className="notice">Only the first 2000 rules are shown.</p>}
      {rules.data && !waitingForTypes && view.total === 0 && (
        <Empty title={rules.data.items.length ? "No rules match these filters" : "No rules yet"}>
          {rules.data.items.length === 0 && <Link className="button" href="/dashboard/rules/new">Create your first rule</Link>}
        </Empty>
      )}

      <ul className="list">
        {view.items.map((rule) => {
          const detail = details.data?.get(rule.id);
          const allowed = canManage(rule, rules.data?.families ?? []);
          const fallback = details.error ? "Unavailable" : "…";
          const family = rules.data?.families.find((f) => f.id === rule.familyId);
          return (
            <li key={rule.id} className="item">
              <div className="row between">
                <h2><Link href={`/dashboard/rules/${rule.id}`}>{rule.name}</Link></h2>
                <Badge tone={rule.enabled ? "ok" : "idle"}>{rule.enabled ? "Active" : "Inactive"}</Badge>
              </div>
              <dl className="facts">
                <div><dt>Scope</dt><dd>{rule.scope === "family" ? `Family: ${family?.name ?? ""}` : "Personal"}</dd></div>
                <div><dt>Targets</dt><dd>{detail ? detail.targets.slice(0, 3).map((t) => targetLabel(t, rules.data!.categories)).join(", ") || "None" : fallback}
                  {detail && detail.targets.length > 3 && ` and ${detail.targets.length - 3} more`}</dd></div>
                <div><dt>Devices</dt><dd>{detail ? detail.assignments.length : fallback}</dd></div>
                <div><dt>Schedule</dt><dd>{detail ? scheduleSummary(detail.schedules) : fallback}</dd></div>
                <div><dt>Created</dt><dd>{formatTime(rule.createdAt)}</dd></div>
                <div><dt>Modified</dt><dd>{formatTime(rule.updatedAt)}</dd></div>
              </dl>
              {allowed && (
                <div className="row">
                  <button type="button" className="button secondary" disabled={action.pending}
                    onClick={() => (rule.enabled ? setConfirm({ kind: "deactivate", rule }) : void toggle(rule))}>
                    {rule.enabled ? "Deactivate" : "Activate"}
                  </button>
                  <Link className="button secondary" href={`/dashboard/rules/${rule.id}`}>Edit</Link>
                  <button type="button" className="button destructive" onClick={() => setConfirm({ kind: "delete", rule })}>Delete</button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      <Pager page={view.page} pages={view.pages} total={view.total} onPage={setPage} />

      <Confirm open={!!confirm} pending={action.pending}
        title={confirm?.kind === "delete" ? "Delete this rule?" : "Deactivate this rule?"}
        action={confirm?.kind === "delete" ? "Delete rule" : "Deactivate rule"}
        onClose={() => setConfirm(null)}
        onConfirm={() => confirm && void (confirm.kind === "delete" ? remove(confirm.rule) : toggle(confirm.rule))}>
        <p>{confirm?.rule.name} ({confirm?.rule.scope === "family" ? "family rule" : "personal rule"})</p>
        <p className="muted">Devices keep their current policy until they sync.</p>
      </Confirm>
    </>
  );
}

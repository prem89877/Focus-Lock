"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent, type ReactNode } from "react";

import { Badge, Confirm, ErrorState, Feedback, Loading, PolicyPath, Select } from "../../components/ui/states.tsx";
import { useAction, useResource } from "../../hooks/use-resource.ts";
import {
  addSchedule,
  addTarget,
  assignDevice,
  deleteRule,
  getRule,
  listAssignments,
  listCategories,
  listDevices,
  listDeviceSync,
  listFamilies,
  listFamilyDevices,
  listSchedules,
  listTargets,
  removeSchedule,
  removeTarget,
  unassignDevice,
  updateRule,
  updateSchedule,
} from "../../services/focus.ts";
import {
  canManage,
  changedSinceApplied,
  deviceHealth,
  eligibleDevices,
  formatSchedule,
  formatTime,
  platformLabel,
  policySteps,
  targetLabel,
} from "../app/status.ts";
import { ScheduleForm, TargetForm } from "./forms.tsx";

const SAVED = "Saved. Devices apply it only after they sync.";

type Removal = { title: string; body: ReactNode; label: string; run: () => Promise<unknown>; leave?: boolean };

export function RuleDetail({ ruleId, userId, created }: { ruleId: string; userId: string; created: boolean }) {
  const router = useRouter();
  const main = useResource(`rule:${ruleId}`, async () => {
    const rule = await getRule(ruleId);
    const [targets, schedules, assignments, categories, families] = await Promise.all([
      listTargets(ruleId),
      listSchedules(ruleId),
      listAssignments(ruleId),
      listCategories(),
      listFamilies(),
    ]);
    const devices = (rule.familyId ? await listFamilyDevices(rule.familyId) : await listDevices()).items;
    return { rule, targets, schedules, assignments, categories: categories.items, families, devices };
  });
  const sync = useResource(`rule-sync:${ruleId}`, async () => new Map((await listDeviceSync()).map((s) => [s.deviceId, s])), 30_000);
  const action = useAction();
  const [name, setName] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [adding, setAdding] = useState("");
  const [removal, setRemoval] = useState<Removal | null>(null);
  const [formKey, setFormKey] = useState(0);

  if (main.error && !main.data) return <ErrorState error={main.error} retry={main.reload} />;
  if (!main.data) return <Loading label="Loading rule" />;

  const { rule, targets, schedules, assignments, categories, families, devices } = main.data;
  const allowed = canManage(rule, families);
  const names = new Map(categories.map((c) => [c.id, c.name]));
  const assigned = new Set(assignments.map((a) => a.deviceId));
  const addable = eligibleDevices(rule, devices, userId).filter((d) => !assigned.has(d.id));
  const refresh = () => { main.reload(); sync.reload(); };

  /** Runs one change, then reloads the rule and its policy status. */
  async function save(work: () => Promise<unknown>) {
    const ok = await action.run(async () => {
      await work();
      return SAVED;
    });
    if (ok) refresh();
    return ok;
  }

  async function rename(event: FormEvent) {
    event.preventDefault();
    if (name?.trim() && (await save(() => updateRule(ruleId, { name: name.trim() })))) setName(null);
  }

  async function confirmRemoval() {
    if (!removal) return;
    const ok = await action.run(async () => {
      await removal.run();
      return SAVED;
    });
    setRemoval(null);
    if (!ok) return;
    if (removal.leave) router.push("/dashboard/rules");
    else refresh();
  }

  return (
    <>
      <div className="row between">
        <h1>{rule.name}</h1>
        <button type="button" className="button secondary" onClick={refresh}>Refresh</button>
      </div>
      {created && <p className="notice success" role="status">Rule created. It blocks only after devices apply the new policy.</p>}
      <Feedback error={action.error} message={action.message} />
      {main.error && <ErrorState error={main.error} retry={main.reload} />}

      <section className="card">
        <div className="row">
          <Badge tone={rule.enabled ? "ok" : "idle"}>{rule.enabled ? "Active" : "Inactive"}</Badge>
          <span className="muted">{rule.scope === "family" ? "Family rule" : "Personal rule"}</span>
        </div>
        <p className="muted">Created {formatTime(rule.createdAt)}. Modified {formatTime(rule.updatedAt)}.</p>
        {!allowed && <p className="notice">You can view this rule. Only a family owner or admin can change it.</p>}
        {allowed && name === null && (
          <div className="row">
            <button type="button" className="button secondary" onClick={() => setName(rule.name)}>Rename</button>
            <button type="button" className="button secondary" disabled={action.pending}
              onClick={() =>
                rule.enabled
                  ? setRemoval({ title: "Deactivate this rule?", body: <p>{rule.name}</p>, label: "Deactivate rule", run: () => updateRule(ruleId, { enabled: false }) })
                  : void save(() => updateRule(ruleId, { enabled: true }))
              }>
              {rule.enabled ? "Deactivate" : "Activate"}
            </button>
            <button type="button" className="button destructive"
              onClick={() => setRemoval({ title: "Delete this rule?", body: <p>{rule.name} ({rule.scope} rule) will be deleted.</p>, label: "Delete rule", run: () => deleteRule(ruleId), leave: true })}>
              Delete
            </button>
          </div>
        )}
        {name !== null && (
          <form onSubmit={rename}>
            <label className="field">
              <span>Rule name</span>
              <input required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <div className="row">
              <button className="button" disabled={action.pending || !name.trim()}>Save name</button>
              <button type="button" className="button secondary" onClick={() => setName(null)}>Cancel</button>
            </div>
          </form>
        )}
      </section>

      <section className="card">
        <h2>Targets</h2>
        {targets.length === 0 && <p className="muted">No targets. This rule blocks nothing.</p>}
        <ul className="list">
          {targets.map((target) => (
            <li className="item" key={target.id}>
              <div className="row between">
                <span>{targetLabel(target, names)}</span>
                {allowed && (
                  <button type="button" className="button tertiary"
                    onClick={() => setRemoval({ title: "Remove this target?", body: <p>{targetLabel(target, names)}</p>, label: "Remove target", run: () => removeTarget(ruleId, target.id) })}>
                    Remove
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
        {allowed && (
          <TargetForm categories={categories} existing={targets} pending={action.pending}
            onAdd={(target) => save(() => addTarget(ruleId, target))} />
        )}
      </section>

      <section className="card">
        <h2>Schedule</h2>
        {schedules.length === 0 && <p className="muted">Always on. Add a time window to limit it.</p>}
        <ul className="list">
          {schedules.map((schedule) => (
            <li className="item" key={schedule.id}>
              {editing === schedule.id ? (
                <ScheduleForm initial={{ days: schedule.days, startTime: schedule.startTime, endTime: schedule.endTime, timezone: schedule.timezone }}
                  pending={action.pending} submitLabel="Save time window" onCancel={() => setEditing(null)}
                  onSubmit={async (next) => {
                    const ok = await save(() => updateSchedule(ruleId, schedule.id, next));
                    if (ok) setEditing(null);
                    return ok;
                  }} />
              ) : (
                <div className="row between">
                  <span>{formatSchedule(schedule)}</span>
                  {allowed && (
                    <div className="row">
                      <button type="button" className="button tertiary" onClick={() => setEditing(schedule.id)}>Edit</button>
                      <button type="button" className="button tertiary"
                        onClick={() => setRemoval({ title: "Remove this time window?", body: <p>{formatSchedule(schedule)}{schedules.length === 1 && ". Without it the rule is always on."}</p>, label: "Remove window", run: () => removeSchedule(ruleId, schedule.id) })}>
                        Remove
                      </button>
                    </div>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
        {allowed && (
          <ScheduleForm key={formKey} pending={action.pending} submitLabel="Add time window"
            onSubmit={async (next) => {
              const ok = await save(() => addSchedule(ruleId, next));
              if (ok) setFormKey((k) => k + 1);
              return ok;
            }} />
        )}
      </section>

      <section className="card">
        <h2>Devices and policy status</h2>
        {sync.error && <ErrorState error={sync.error} retry={sync.reload} />}
        {assignments.length === 0 && <p className="muted">Not assigned to any device.</p>}
        <ul className="list">
          {assignments.map(({ deviceId }) => {
            const device = devices.find((d) => d.id === deviceId);
            const state = sync.data?.get(deviceId);
            const health = deviceHealth({ status: device?.status ?? "active" }, state);
            return (
              <li className="item" key={deviceId}>
                <div className="row between">
                  <Link href={`/dashboard/devices/${deviceId}`}>
                    {device ? `${device.name} (${platformLabel(device.platform)})` : "Device"}
                  </Link>
                  <Badge tone={health.tone}>{health.label}</Badge>
                </div>
                {state && <PolicyPath steps={policySteps(state)} />}
                <span className="muted">{health.detail}</span>
                {state && (
                  <span className="muted">
                    Last delivery: {formatTime(state.lastDeliveredAt)}. Last applied: {formatTime(state.lastAppliedAt)}.
                  </span>
                )}
                {changedSinceApplied(rule.updatedAt, state) && <span className="muted">The latest rule change is not confirmed on this device.</span>}
                {allowed && (
                  <div className="row">
                    <button type="button" className="button tertiary"
                      onClick={() => setRemoval({ title: "Remove this device?", body: <p>{device?.name ?? "This device"} will no longer use {rule.name} after its next sync.</p>, label: "Remove device", run: () => unassignDevice(ruleId, deviceId) })}>
                      Remove assignment
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
        {allowed && addable.length > 0 && (
          <>
            <Select label="Add a device" value={adding} onChange={setAdding}
              options={[["", "Choose a device"], ...addable.map((d): [string, string] => [d.id, `${d.name} (${d.scope})`])]} />
            <div className="row">
              <button type="button" className="button secondary" disabled={!adding || action.pending}
                onClick={async () => { if (await save(() => assignDevice(ruleId, adding))) setAdding(""); }}>
                Assign device
              </button>
            </div>
          </>
        )}
        {allowed && addable.length === 0 && <p className="muted">No other eligible devices.</p>}
      </section>

      <Confirm open={!!removal} title={removal?.title ?? ""} action={removal?.label ?? "Confirm"} pending={action.pending}
        onClose={() => setRemoval(null)} onConfirm={() => void confirmRemoval()}>
        {removal?.body}
      </Confirm>
    </>
  );
}

"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";

import { Confirm, ErrorState, Feedback, Loading, QuotaList, Select } from "../../components/ui/states.tsx";
import { useAction, useResource } from "../../hooks/use-resource.ts";
import {
  addSchedule,
  addTarget,
  assignDevice,
  createRule,
  getQuota,
  listCategories,
  listDevices,
  listFamilies,
  listFamilyDevices,
  updateRule,
  type ScheduleInput,
} from "../../services/focus.ts";
import { eligibleDevices, formatSchedule, platformLabel, targetLabel } from "../app/status.ts";
import { targetKey, type TargetInput } from "./drafts.ts";
import { ScheduleForm, TargetForm } from "./forms.tsx";

export function RuleCreate({ userId, initialCategory }: { userId: string; initialCategory: string }) {
  const router = useRouter();
  const base = useResource("rule-create", async () => {
    const [categories, families, devices, quota] = await Promise.all([listCategories(), listFamilies(), listDevices(), getQuota()]);
    return { categories: categories.items, families: families.filter((f) => f.role !== "member"), devices: devices.items, quota };
  });
  const [familyId, setFamilyId] = useState("");
  // A manager's family device list and the family quota depend on the chosen family.
  const family = useResource(`rule-family:${familyId}`, async () => {
    if (!familyId) return null;
    const [devices, quota] = await Promise.all([listFamilyDevices(familyId), getQuota(familyId)]);
    return { devices: devices.items, quota };
  });
  const [name, setName] = useState("");
  const [enabled, setEnabled] = useState(true);
  const [targets, setTargets] = useState<TargetInput[]>([]);
  const [schedules, setSchedules] = useState<ScheduleInput[]>([]);
  const [deviceIds, setDeviceIds] = useState<string[]>([]);
  const [confirming, setConfirming] = useState(false);
  // Set once the rule exists but a later step failed: submitting again would duplicate it.
  const [partial, setPartial] = useState<{ ruleId: string; failures: string[] } | null>(null);
  const action = useAction();

  if (base.error && !base.data) return <ErrorState error={base.error} retry={base.reload} />;
  if (!base.data) return <Loading />;

  const { categories, families } = base.data;
  const names = new Map(categories.map((c) => [c.id, c.name]));
  const scope = { scope: familyId ? "family" : "personal", familyId: familyId || null };
  const devices = eligibleDevices(scope, familyId ? (family.data?.devices ?? []) : base.data.devices, userId);
  const quota = familyId ? family.data?.quota : base.data.quota;
  const ruleResource = familyId ? "family_rules" : "personal_rules";
  const full = quota?.find((q) => q.resource === ruleResource)?.canAdd === false;

  function review(event: FormEvent) {
    event.preventDefault();
    if (name.trim()) setConfirming(true);
  }

  async function create() {
    await action.run(async () => {
      const { ruleId } = (await createRule({ name: name.trim(), ...(familyId && { familyId }) })).data;
      const failures: string[] = [];
      const step = async (label: string, work: () => Promise<unknown>) => {
        try {
          await work();
        } catch (error) {
          failures.push(`${label}: ${error instanceof Error ? error.message : "failed"}`);
        }
      };
      // Deactivate first, so an inactive rule is never live while its parts are added.
      if (!enabled) await step("Deactivate", () => updateRule(ruleId, { enabled: false }));
      for (const target of targets) await step(targetLabel({ ...blank, ...target }, names), () => addTarget(ruleId, target));
      for (const schedule of schedules) await step("Schedule", () => addSchedule(ruleId, schedule));
      for (const deviceId of deviceIds) {
        await step(`Device ${devices.find((d) => d.id === deviceId)?.name ?? ""}`, () => assignDevice(ruleId, deviceId));
      }
      if (failures.length) setPartial({ ruleId, failures });
      else router.push(`/dashboard/rules/${ruleId}?created=1`);
    });
    setConfirming(false);
  }

  if (partial) {
    return (
      <div className="card state" role="alert">
        <h1>Rule saved, but not completely</h1>
        <ul className="list">
          {partial.failures.map((failure) => <li className="item" key={failure}>{failure}</li>)}
        </ul>
        <p>Open the rule to finish it. Do not create it again.</p>
        <Link className="button" href={`/dashboard/rules/${partial.ruleId}`}>Open rule</Link>
      </div>
    );
  }

  return (
    <>
      <h1>Create blocking rule</h1>
      {quota && <section className="card"><QuotaList quotas={quota} resources={[ruleResource]} /></section>}
      {family.error && <ErrorState error={family.error} retry={family.reload} />}

      <section className="card">
        <h2>Rule</h2>
        <label className="field">
          <span>Rule name</span>
          <input form="create-rule" required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <Select label="Scope" value={familyId}
          onChange={(value) => { setFamilyId(value); setDeviceIds([]); }}
          options={[["", "Personal"], ...families.map((f): [string, string] => [f.id, `Family: ${f.name}`])]} />
        <label className="check">
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
          Activate this rule
        </label>
      </section>

      <section className="card">
        <h2>What to block</h2>
        <ul className="list">
          {targets.map((target) => (
            <li className="item" key={targetKey(target)}>
              <div className="row between">
                <span>{targetLabel({ ...blank, ...target }, names)}</span>
                <button type="button" className="button tertiary" onClick={() => setTargets((old) => old.filter((t) => t !== target))}>Remove</button>
              </div>
            </li>
          ))}
        </ul>
        <TargetForm categories={categories} existing={targets} pending={action.pending} initialCategory={initialCategory}
          onAdd={(target) => { setTargets((old) => [...old, target]); return true; }} />
      </section>

      <section className="card">
        <h2>When</h2>
        {schedules.length === 0 && <p className="muted">Without a time window the rule is always on.</p>}
        <ul className="list">
          {schedules.map((schedule, index) => (
            <li className="item" key={index}>
              <div className="row between">
                <span>{formatSchedule({ ...schedule, overnight: schedule.endTime < schedule.startTime })}</span>
                <button type="button" className="button tertiary" onClick={() => setSchedules((old) => old.filter((_, i) => i !== index))}>Remove</button>
              </div>
            </li>
          ))}
        </ul>
        <ScheduleForm pending={action.pending} submitLabel="Add time window"
          onSubmit={(schedule) => { setSchedules((old) => [...old, schedule]); return true; }} />
      </section>

      <section className="card">
        <h2>Devices</h2>
        {familyId && family.loading && <Loading />}
        {devices.length === 0 && !(familyId && family.loading) && <p className="muted">No eligible active devices in this scope.</p>}
        <div className="checks">
          {devices.map((device) => (
            <label className="check" key={device.id}>
              <input type="checkbox" checked={deviceIds.includes(device.id)}
                onChange={(e) => setDeviceIds((old) => (e.target.checked ? [...old, device.id] : old.filter((i) => i !== device.id)))} />
              {device.name} ({platformLabel(device.platform)}, {device.scope})
            </label>
          ))}
        </div>
      </section>

      <Feedback error={action.error} message={null} />
      {full && <p className="notice">No more rules can be added in this scope under the current plan.</p>}
      <form id="create-rule" onSubmit={review}>
        <button className="button" disabled={full || action.pending || !name.trim()}>Create rule</button>
      </form>

      <Confirm open={confirming} title="Create this rule?" action="Create rule" pending={action.pending}
        onConfirm={create} onClose={() => setConfirming(false)}>
        <p>
          {name.trim()}: {targets.length} targets, {schedules.length} time windows, {deviceIds.length} devices.
        </p>
        {(targets.length === 0 || deviceIds.length === 0) && <p>It will block nothing until it has both a target and a device.</p>}
      </Confirm>
    </>
  );
}

const blank = { id: "", type: "", categoryId: null, domain: null, platform: null, appIdentifier: null, selectionRef: null, deviceId: null };

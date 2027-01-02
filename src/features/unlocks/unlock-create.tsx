"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { Confirm, Empty, ErrorState, Feedback, Loading, Select } from "../../components/ui/states.tsx";
import { useAction, useResource } from "../../hooks/use-resource.ts";
import { createUnlock, getUnlockPolicy, listPartners, setUnlockPolicy } from "../../services/family.ts";
import { listAssignments, listDevices, listFamilies, listRules, type Rule } from "../../services/focus.ts";
import { MODE_LABELS, modeLabel, REASONS } from "../app/family-status.ts";
import { canManage, formatTime } from "../app/status.ts";

function RuleForm({ rule, userId, manage }: { rule: Rule; userId: string; manage: boolean }) {
  const router = useRouter();
  const data = useResource(`unlock-rule-${rule.id}`, async () => {
    const [policy, assigned, devices, partners] = await Promise.all([
      getUnlockPolicy(rule.id),
      listAssignments(rule.id),
      listDevices(),
      listPartners(),
    ]);
    const ids = new Set(assigned.map((a) => a.deviceId));
    return {
      policy,
      // Unlocks can only be requested for your own active devices.
      devices: devices.items.filter((d) => ids.has(d.id) && d.userId === userId && d.status === "active"),
      partners: partners.filter((p) => p.role === "protected" && p.status === "active"),
    };
  });
  const [deviceId, setDevice] = useState("");
  const [type, setType] = useState<"standard" | "emergency">("standard");
  const [reason, setReason] = useState("other");
  const [partnershipId, setPartner] = useState("");
  const [mode, setMode] = useState("");
  const [lock, setLock] = useState("60");
  const [asking, setAsking] = useState(false);
  const action = useAction();
  const method = useAction();

  if (data.error) return <ErrorState error={data.error} retry={data.reload} />;
  if (!data.data) return <Loading label="Loading rule" />;
  const { policy, devices, partners } = data.data;
  const needsPartner = type === "standard" && policy.mode === "accountability";
  const partner = partnershipId || (partners.length === 1 ? partners[0]!.partnershipId : "");
  const device = deviceId || (devices.length === 1 ? devices[0]!.id : "");
  const ready = !!device && (!needsPartner || !!partner);

  const explain =
    type === "emergency"
      ? "Emergency unlock lasts 15 minutes, once per day. Family members need approval from a family owner or admin."
      : policy.mode === "cooldown"
        ? "You wait 30 minutes, then finish the request yourself."
        : policy.mode === "accountability"
          ? "Your chosen partner must approve. For a family rule the partner must be a family owner or admin."
          : policy.mode === "timed"
            ? `This rule cannot be unlocked while its lock runs. Locked until ${formatTime(policy.lockedUntil, "not set")}.`
            : "This rule unlocks as soon as you ask.";

  return (
    <>
      <div className="card">
        <h2>Request</h2>
        <p className="muted">Unlock method: {modeLabel(policy.mode)}</p>
        {devices.length === 0 ? (
          <p className="notice error">None of your active devices is assigned to this rule.</p>
        ) : (
          <>
            <Select label="Device" value={device} onChange={setDevice} options={[["", "Choose a device"], ...devices.map((d): [string, string] => [d.id, d.name])]} />
            <Select label="Request type" value={type} onChange={(v) => setType(v === "emergency" ? "emergency" : "standard")} options={[["standard", "Standard"], ["emergency", "Emergency (15 minutes)"]]} />
            <Select label="Reason" value={reason} onChange={setReason} options={REASONS} />
            {needsPartner && (
              <Select label="Accountability partner" value={partner} onChange={setPartner}
                options={[["", partners.length ? "Choose a partner" : "No active partner"], ...partners.map((p): [string, string] => [p.partnershipId, p.displayName ?? "Unnamed partner"])]} />
            )}
            <p>{explain}</p>
            <button type="button" className="button" disabled={!ready || action.pending} onClick={() => setAsking(true)}>
              Request unlock
            </button>
          </>
        )}
        <Feedback error={action.error} message={action.message} />
      </div>

      {manage && (
        <div className="card">
          <h2>Unlock method for this rule</h2>
          <Select label="Method" value={mode || policy.mode} onChange={setMode}
            options={["flexible", "timed", "cooldown", "accountability"].map((m): [string, string] => [m, MODE_LABELS[m]!])} />
          {(mode || policy.mode) === "timed" && (
            <Select label="Lock for" value={lock} onChange={setLock} options={[["60", "1 hour"], ["240", "4 hours"], ["1440", "1 day"], ["10080", "7 days"]]} />
          )}
          <button type="button" className="button secondary" disabled={method.pending || !mode}
            onClick={() => void method.run(async () => {
              await setUnlockPolicy(rule.id, mode === "timed" ? { mode, lockMinutes: Number(lock) } : { mode });
              setMode("");
              data.reload();
              return "Unlock method saved.";
            })}>
            Save method
          </button>
          <Feedback error={method.error} message={method.message} />
        </div>
      )}

      <Confirm open={asking} title="Request unlock" action="Send request" pending={action.pending} onClose={() => setAsking(false)}
        onConfirm={() =>
          void action
            .run(async () => {
              const created = await createUnlock({ ruleId: rule.id, deviceId: device, type, reasonCode: reason, ...(needsPartner && { partnershipId: partner }) });
              router.push(`/dashboard/unlock-requests/${created.requestId}`);
              return "Request sent.";
            })
            .then(() => setAsking(false))
        }>
        <p>{explain}</p>
      </Confirm>
    </>
  );
}

export function UnlockCreate({ userId }: { userId: string }) {
  const rules = useResource("unlock-create-rules", async () => {
    const [list, families] = await Promise.all([listRules(), listFamilies()]);
    return { items: list.items.filter((r) => r.enabled), families };
  });
  const [ruleId, setRule] = useState("");
  const rule = rules.data?.items.find((r) => r.id === ruleId);

  return (
    <>
      <h1>Request unlock</h1>
      {rules.error && <ErrorState error={rules.error} retry={rules.reload} />}
      {!rules.data && !rules.error && <Loading label="Loading rules" />}
      {rules.data?.items.length === 0 && (
        <Empty title="No active rules">
          <p>Only an active blocking rule can be unlocked.</p>
        </Empty>
      )}
      {rules.data && rules.data.items.length > 0 && (
        <Select label="Blocking rule" value={ruleId} onChange={setRule}
          options={[["", "Choose a rule"], ...rules.data.items.map((r): [string, string] => [r.id, `${r.name} (${r.scope})`])]} />
      )}
      {rule && <RuleForm key={rule.id} rule={rule} userId={userId} manage={canManage(rule, rules.data!.families)} />}
    </>
  );
}

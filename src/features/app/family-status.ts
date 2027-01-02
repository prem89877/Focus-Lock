// Display logic only. The backend decides eligibility, permissions and enforcement.
import type { Approval, Member, Role, Unlock, UnlockDetail } from "../../services/family.ts";
import type { Step, Tone } from "./status.ts";

export const ROLE_LABELS: Record<Role, string> = { owner: "Owner", admin: "Admin", member: "Member" };

/** Mirrors the backend rules so that unusable buttons stay hidden. It is not a security check. */
export function memberActions(myRole: Role, myId: string, member: Pick<Member, "userId" | "role">) {
  const other = member.userId !== myId && member.role !== "owner";
  return {
    changeRole: other && myRole === "owner",
    remove: other && (myRole === "owner" || (myRole === "admin" && member.role === "member")),
  };
}

const STATUS: Record<string, [string, Tone]> = {
  pending: ["Awaiting approval", "warn"],
  cooling_down: ["Cooling down", "warn"],
  approved: ["Approved and activated", "ok"],
  active: ["Active", "ok"],
  rejected: ["Rejected", "bad"],
  expired: ["Expired", "idle"],
  cancelled: ["Cancelled", "idle"],
  revoked: ["Revoked", "idle"],
};

export function statusView(status: string): { label: string; tone: Tone } {
  const [label, tone] = STATUS[status] ?? [status.replace(/_/g, " "), "idle"];
  return { label, tone };
}

export const MODE_LABELS: Record<string, string> = {
  flexible: "Immediate",
  timed: "Locked for a set time",
  cooldown: "30-minute cooldown",
  accountability: "Partner approval",
  emergency: "Emergency",
};

export const modeLabel = (mode: string) => MODE_LABELS[mode] ?? mode;

export const REASONS: [string, string][] = [
  ["work", "Work"],
  ["study", "Study"],
  ["health", "Health"],
  ["safety", "Safety"],
  ["mistake", "Blocked by mistake"],
  ["other", "Other"],
];

export function approvalNeeded(approvalType: string): string {
  if (approvalType === "partner") return "Accountability partner";
  if (approvalType === "family") return "Family owner or admin";
  return "None";
}

const STAGES: Record<string, { label: string; tone: Tone }> = {
  not_activated: { label: "Not activated. Your device is unchanged.", tone: "idle" },
  awaiting_policy: { label: "Activated. Waiting for a new policy.", tone: "warn" },
  policy_generated: { label: "Policy generated. Not yet delivered to the device.", tone: "warn" },
  policy_delivered: { label: "Policy delivered. The device has not confirmed it.", tone: "warn" },
  applied: { label: "The device confirmed the unlock.", tone: "ok" },
  device_failed: { label: "The device failed to apply the policy.", tone: "bad" },
  awaiting_restoration: { label: "Unlock ended. Waiting for the restoring policy.", tone: "warn" },
  restoration_generated: { label: "Restrictions regenerated. Not yet delivered.", tone: "warn" },
  restoration_delivered: { label: "Restrictions delivered. The device has not confirmed them.", tone: "warn" },
  restoration_applied: { label: "The device confirmed the restrictions are back.", tone: "ok" },
};

export const stageView = (stage: string) => STAGES[stage] ?? { label: "Enforcement unknown", tone: "idle" as Tone };

/** A later step is done only when the server reports a stage at or beyond it. */
export function unlockSteps(detail: Pick<UnlockDetail, "approvedAt" | "enforcement">): Step[] {
  const stage = detail.enforcement.stage;
  const restoring = stage.includes("restoration");
  const level = stage.endsWith("applied") ? 3 : stage.endsWith("delivered") ? 2 : stage.endsWith("generated") ? 1 : 0;
  const note = (done: boolean) => (done ? "Confirmed" : "Not confirmed");
  const names = restoring
    ? ["Restore policy generated", "Restore delivered", "Restore applied"]
    : ["Policy generated", "Delivered", "Applied by device"];
  return [
    { label: "Activated", done: !!detail.approvedAt, note: note(!!detail.approvedAt) },
    ...names.map((label, index) => ({ label, done: level > index, note: note(level > index) })),
  ];
}

export function unlockActions(unlock: Pick<Unlock, "status" | "canComplete">) {
  return {
    cancel: unlock.status === "pending" || unlock.status === "cooling_down",
    // canComplete is computed by the server. A local countdown never enables this.
    complete: unlock.status === "cooling_down" && unlock.canComplete,
    end: unlock.status === "approved",
  };
}

/** Approximate time left for display. Uses the device clock, so it never grants anything. */
export function countdown(until: string | null, now: number): string | null {
  if (!until) return null;
  const seconds = Math.ceil((Date.parse(until) - now) / 1000);
  if (!(seconds > 0)) return null;
  const pad = (n: number) => String(n).padStart(2, "0");
  const hours = Math.floor(seconds / 3600);
  const rest = `${pad(Math.floor((seconds % 3600) / 60))}:${pad(seconds % 60)}`;
  return hours ? `${hours}:${rest}` : rest;
}

/**
 * The approvals list has no approval type. The database gives pending emergency requests to family
 * owners and admins, and pending standard requests to the chosen partner.
 */
export function splitApprovals(items: Approval[], kind: "family" | "partner") {
  const mine = items.filter((a) => (a.type === "emergency") === (kind === "family"));
  return {
    pending: mine.filter((a) => a.status === "pending"),
    open: mine.filter((a) => a.status !== "pending"),
  };
}

/** Accepts the bare invitation code, tolerating spaces and line breaks from copy and paste. */
export const cleanCode = (value: string) => value.replace(/\s+/g, "");

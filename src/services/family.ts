// Family, accountability and unlock calls. Every path is an existing backend route.
import { apiRequest } from "./api-client.ts";
import type { Paged } from "./focus.ts";

const id = encodeURIComponent;
const get = async <T>(path: string) => (await apiRequest<T>(path)).data;
const send = async <T>(method: "POST" | "PATCH" | "PUT" | "DELETE", path: string, body?: unknown) =>
  (await apiRequest<T>(path, { method: method as "POST", body })).data;

export type Role = "owner" | "admin" | "member";
export type Member = { userId: string; displayName: string | null; role: Role; joinedAt: string };
export type Invitation = { id: string; email: string | null; role: string; expiresAt: string; createdAt: string };
export type FamilySubscription = { plan: string | null; overQuota: boolean };
export type Partner = {
  partnershipId: string;
  role: "protected" | "partner";
  status: string;
  displayName: string | null;
  invitedEmail: string | null;
  expiresAt: string | null;
  acceptedAt: string | null;
  createdAt: string | null;
};
export type Unlock = {
  requestId: string;
  ruleId: string;
  deviceId: string;
  familyId: string | null;
  type: string;
  mode: string;
  approvalType: string;
  status: string;
  reasonCode: string;
  windowMinutes: number;
  requestedAt: string;
  availableAt: string | null;
  canComplete: boolean;
  decisionDeadline: string | null;
  approvedAt: string | null;
  expiresAt: string | null;
  closedAt: string | null;
};
export type UnlockDetail = Unlock & {
  enforcement: { stage: string; lastDeviceReportAt: string | null };
  history: { actor: string; decision: string; reasonCode: string | null; at: string }[];
};
export type Approval = {
  requestId: string;
  requesterName: string | null;
  ruleName: string;
  type: string;
  status: string;
  reasonCode: string;
  requestedAt: string;
  decisionDeadline: string | null;
  expiresAt: string | null;
};
export type UnlockPolicy = { mode: string; windowMinutes: number; lockedUntil: string | null };

// Families
const family = (familyId: string) => `/api/families/${id(familyId)}`;
export const createFamily = (name: string) => send<{ familyId: string }>("POST", "/api/families", { name });
export const listMembers = (familyId: string) => get<Member[]>(`${family(familyId)}/members`);
export const changeRole = (familyId: string, userId: string, role: "admin" | "member") =>
  send("PATCH", `${family(familyId)}/members/${id(userId)}`, { role });
export const removeMember = (familyId: string, userId: string) => send("DELETE", `${family(familyId)}/members/${id(userId)}`);
export const listInvitations = (familyId: string) => get<Invitation[]>(`${family(familyId)}/invitations`);
export const inviteMember = (familyId: string, email: string) =>
  send<{ invitationId: string; token: string }>("POST", `${family(familyId)}/invitations`, { email });
export const revokeInvitation = (familyId: string, invitationId: string) =>
  send("DELETE", `${family(familyId)}/invitations/${id(invitationId)}`);
export const acceptFamilyInvitation = (token: string) =>
  send<{ familyId: string }>("POST", `/api/family-invitations/${id(token)}/accept`);
export const getFamilySubscription = (familyId: string) => get<FamilySubscription>(`${family(familyId)}/subscription`);

// Family devices
const assignment = (deviceId: string) => `/api/devices/${id(deviceId)}/family-assignment`;
export const requestFamilyDevice = (deviceId: string, familyId: string) => send("POST", assignment(deviceId), { familyId });
export const removeFamilyDevice = (deviceId: string) => send("DELETE", assignment(deviceId));
export const decideFamilyDevice = (deviceId: string, approve: boolean) =>
  send("POST", `${assignment(deviceId)}/decision`, { approve });

// Accountability partners
export const listPartners = () => get<Partner[]>("/api/accountability/partners");
export const invitePartner = (email: string) =>
  send<{ partnershipId: string; token: string }>("POST", "/api/accountability/invitations", { email });
export const acceptPartnerInvitation = (token: string) =>
  send<{ partnershipId: string }>("POST", `/api/accountability/invitations/${id(token)}/accept`);
export const revokePartner = (partnershipId: string) => send("DELETE", `/api/accountability/partners/${id(partnershipId)}`);

// Unlocks
const unlock = (requestId: string) => `/api/unlock-requests/${id(requestId)}`;
export const listUnlocks = (status: string, offset: number, limit = 10) =>
  get<Paged<Unlock>>(`/api/unlock-requests?limit=${limit}&offset=${offset}${status ? `&status=${id(status)}` : ""}`);
export const getUnlock = (requestId: string) => get<UnlockDetail>(unlock(requestId));
export const createUnlock = (body: {
  ruleId: string;
  deviceId: string;
  type: "standard" | "emergency";
  reasonCode: string;
  partnershipId?: string;
}) => send<Unlock>("POST", "/api/unlock-requests", body);
export const completeCooldown = (requestId: string) => send<{ status: string }>("POST", `${unlock(requestId)}/complete`);
export const cancelUnlock = (requestId: string) => send("POST", `${unlock(requestId)}/cancel`);
export const revokeUnlock = (requestId: string) => send("POST", `${unlock(requestId)}/revoke`, {});
export const listApprovals = () => get<Approval[]>("/api/unlock-approvals");
export const decideUnlock = (requestId: string, approve: boolean) =>
  send<{ status: string }>("POST", `/api/unlock-approvals/${id(requestId)}/decision`, { approve });
export const getUnlockPolicy = (ruleId: string) => get<UnlockPolicy>(`/api/blocking-rules/${id(ruleId)}/unlock-policy`);
export const setUnlockPolicy = (ruleId: string, body: { mode: string; lockMinutes?: number }) =>
  send<UnlockPolicy>("PUT", `/api/blocking-rules/${id(ruleId)}/unlock-policy`, body);

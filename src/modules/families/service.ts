import { z } from "zod";

import { AppError } from "../../lib/errors/app-error.ts";
import { dbError, unwrap } from "../../lib/errors/db-error.ts";
import { generateToken, hashToken, TOKEN_PATTERN } from "../../lib/security/tokens.ts";
import type { Db } from "../../lib/supabase/types.ts";

export type FamilyRole = "owner" | "admin" | "member";
export const MANAGERS: readonly FamilyRole[] = ["owner", "admin"];

export const createFamilySchema = z.strictObject({ name: z.string().trim().min(1).max(100) });
// No role field: invitations always create ordinary members; the owner can promote afterwards.
export const createInvitationSchema = z.strictObject({
  email: z.string().trim().toLowerCase().pipe(z.email().max(254)),
});
export const changeRoleSchema = z.strictObject({ role: z.enum(["admin", "member"]) });

/** The caller's active role, or null. */
export async function findRole(db: Db, userId: string, familyId: string): Promise<FamilyRole | null> {
  const row = unwrap(
    await db
      .from("family_memberships")
      .select("role")
      .eq("family_id", familyId)
      .eq("user_id", userId)
      .eq("status", "active")
      .maybeSingle(),
  );
  return (row?.role as FamilyRole | undefined) ?? null;
}

/** Non-members get NOT_FOUND so that family IDs cannot be probed. */
export async function requireRole(
  db: Db,
  userId: string,
  familyId: string,
  allowed?: readonly FamilyRole[],
): Promise<FamilyRole> {
  const role = await findRole(db, userId, familyId);
  if (!role) throw new AppError("NOT_FOUND", "Family not found");
  if (allowed && !allowed.includes(role)) {
    throw new AppError("AUTHORIZATION_ERROR", "Your family role does not allow this");
  }
  return role;
}

export async function createFamily(db: Db, name: string) {
  // families.created_by references profiles, so repair a missing profile first.
  unwrap(await db.rpc("ensure_my_profile"));
  // One database function creates the family and its owner membership atomically.
  const familyId = unwrap(await db.rpc("create_family", { p_name: name }));
  return { familyId };
}

type FamilyRow = { id: string; name: string; status: string; created_at: string };

const toFamily = (family: FamilyRow, role: FamilyRole) => ({
  id: family.id,
  name: family.name,
  status: family.status,
  role,
  createdAt: family.created_at,
});

export async function listFamilies(db: Db, userId: string) {
  const memberships =
    unwrap(
      await db.from("family_memberships").select("family_id, role").eq("user_id", userId).eq("status", "active"),
    ) ?? [];
  if (memberships.length === 0) return [];
  const families =
    unwrap(
      await db
        .from("families")
        .select("id, name, status, created_at")
        .in("id", memberships.map((m) => m.family_id))
        .order("created_at", { ascending: true }),
    ) ?? [];
  const roles = new Map(memberships.map((m) => [m.family_id, m.role as FamilyRole]));
  return families.map((family) => toFamily(family, roles.get(family.id)!));
}

export async function getFamily(db: Db, userId: string, familyId: string) {
  const role = await requireRole(db, userId, familyId);
  const family = unwrap(
    await db.from("families").select("id, name, status, created_at").eq("id", familyId).maybeSingle(),
  );
  if (!family) throw new AppError("NOT_FOUND", "Family not found");
  return toFamily(family, role);
}

export async function listMembers(db: Db, userId: string, familyId: string) {
  await requireRole(db, userId, familyId);
  // The function exposes only ID, display name, role and join date.
  const rows = unwrap(await db.rpc("list_family_members", { p_family_id: familyId })) ?? [];
  return rows.map((row) => ({
    userId: row.user_id,
    displayName: row.display_name,
    role: row.role,
    joinedAt: row.joined_at,
  }));
}

export async function changeMemberRole(
  db: Db,
  userId: string,
  familyId: string,
  memberId: string,
  role: "admin" | "member",
) {
  await requireRole(db, userId, familyId, ["owner"]);
  unwrap(await db.rpc("change_family_member_role", { p_family_id: familyId, p_user_id: memberId, p_role: role }), {
    "22023": ["NOT_FOUND", "Member not found"],
  });
}

export async function removeMember(db: Db, userId: string, familyId: string, memberId: string) {
  await requireRole(db, userId, familyId, MANAGERS);
  // The function protects the owner and lets only the owner remove an admin.
  unwrap(await db.rpc("remove_family_member", { p_family_id: familyId, p_user_id: memberId }));
}

export async function createInvitation(db: Db, userId: string, familyId: string, email: string) {
  await requireRole(db, userId, familyId, MANAGERS);

  // Best effort only: the schema has no uniqueness rule for pending invitations.
  const pending = unwrap(
    await db
      .from("family_invitations")
      .select("id")
      .eq("family_id", familyId)
      .eq("invited_email", email)
      .is("accepted_at", null)
      .is("revoked_at", null)
      .gt("expires_at", new Date().toISOString())
      .limit(1),
  );
  if (pending?.length) throw new AppError("CONFLICT", "A pending invitation already exists for this email");

  const token = generateToken();
  const invitationId = unwrap(
    await db.rpc("create_family_invitation", {
      p_family_id: familyId,
      p_token_hash: hashToken(token),
      p_role: "member",
      p_invited_email: email,
    }),
  );
  // The raw token is returned once and never stored.
  return { invitationId, token };
}

export async function listInvitations(db: Db, userId: string, familyId: string) {
  await requireRole(db, userId, familyId, MANAGERS);
  const rows =
    unwrap(
      await db
        .from("family_invitations")
        .select("id, invited_email, role, expires_at, created_at")
        .eq("family_id", familyId)
        .is("accepted_at", null)
        .is("revoked_at", null)
        .gt("expires_at", new Date().toISOString())
        .order("created_at", { ascending: false })
        .limit(50),
    ) ?? [];
  return rows.map((row) => ({
    id: row.id,
    email: row.invited_email,
    role: row.role,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
  }));
}

export async function revokeInvitation(db: Db, userId: string, familyId: string, invitationId: string) {
  await requireRole(db, userId, familyId, MANAGERS);
  const invitation = unwrap(
    await db
      .from("family_invitations")
      .select("id")
      .eq("id", invitationId)
      .eq("family_id", familyId)
      .maybeSingle(),
  );
  if (!invitation) throw new AppError("NOT_FOUND", "Invitation not found");
  unwrap(await db.rpc("revoke_family_invitation", { p_invitation_id: invitationId }), {
    "22023": ["CONFLICT", "The invitation is no longer pending"],
  });
}

/** Expiry, replay, email binding and the member limit are all checked inside one database function. */
export async function acceptInvitation(db: Db, token: string) {
  const invalid = "Invalid or expired invitation";
  if (!TOKEN_PATTERN.test(token)) throw new AppError("VALIDATION_ERROR", invalid);
  const { data, error } = await db.rpc("accept_family_invitation", { p_token: token });
  if (error) {
    throw dbError(error, {
      "22023": ["VALIDATION_ERROR", invalid],
      "23505": ["CONFLICT", "You are already a member of this family"],
    });
  }
  return { familyId: data };
}

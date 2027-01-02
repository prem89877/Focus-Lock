import { z } from "zod";

import { AppError } from "../../lib/errors/app-error.ts";
import { unwrap } from "../../lib/errors/db-error.ts";
import { generateToken, hashToken, TOKEN_PATTERN } from "../../lib/security/tokens.ts";
import type { Db } from "../../lib/supabase/types.ts";

// Writes go through the 0019 functions: they check consent, ownership and expiry and audit.

export const inviteSchema = z.strictObject({
  email: z.string().trim().toLowerCase().pipe(z.email().max(254)),
});
export const listPartnersSchema = z.strictObject({
  role: z.enum(["protected", "partner"]).optional(),
  status: z.enum(["pending", "active", "revoked", "expired"]).optional(),
});

/** Own sent invitations and partnerships. A received invitation is visible only after acceptance. */
export async function listPartners(db: Db, q: z.infer<typeof listPartnersSchema>) {
  const rows = unwrap(await db.rpc("list_my_accountability_partners")) ?? [];
  const details =
    unwrap(
      await db.from("accountability_partners").select("id, invited_email, expires_at, accepted_at, created_at"),
    ) ?? [];
  const byId = new Map(details.map((d) => [d.id, d]));
  const now = Date.now();
  return rows
    .map((row) => {
      const detail = byId.get(row.partnership_id);
      const expired = row.status === "pending" && !!detail && Date.parse(detail.expires_at) <= now;
      return {
        partnershipId: row.partnership_id,
        role: row.my_role,
        status: expired ? "expired" : row.status,
        displayName: row.other_display_name ?? null,
        invitedEmail: row.my_role === "protected" ? (detail?.invited_email ?? null) : null,
        expiresAt: row.status === "pending" ? (detail?.expires_at ?? null) : null,
        acceptedAt: detail?.accepted_at ?? null,
        createdAt: detail?.created_at ?? null,
      };
    })
    .filter((p) => (!q.role || p.role === q.role) && (!q.status || p.status === q.status));
}

/** Always bound to an email, so only that verified account can accept. No email is sent. */
export async function invitePartner(db: Db, user: { id: string; email?: string }, email: string) {
  if (user.email?.toLowerCase() === email) {
    throw new AppError("VALIDATION_ERROR", "You cannot be your own accountability partner");
  }
  // Best effort: the schema has no uniqueness rule for pending invitations.
  const pending = unwrap(
    await db
      .from("accountability_partners")
      .select("id")
      .eq("user_id", user.id)
      .eq("status", "pending")
      .eq("invited_email", email)
      .gt("expires_at", new Date().toISOString())
      .limit(1),
  );
  if (pending?.length) throw new AppError("CONFLICT", "A pending invitation already exists for this email");

  const token = generateToken();
  const partnershipId = unwrap(
    await db.rpc("invite_accountability_partner", { p_token_hash: hashToken(token), p_invited_email: email }),
  );
  // The raw token is returned once and never stored.
  return { partnershipId, token };
}

export async function acceptPartnerInvitation(db: Db, token: string) {
  const invalid = "Invalid or expired invitation";
  if (!TOKEN_PATTERN.test(token)) throw new AppError("VALIDATION_ERROR", invalid);
  const partnershipId = unwrap(await db.rpc("accept_accountability_invitation", { p_token: token }), {
    "22023": ["VALIDATION_ERROR", invalid],
    "23505": ["CONFLICT", "You are already this user's accountability partner"],
  });
  return { partnershipId };
}

/** Either side ends a partnership; the sender also withdraws a pending invitation this way. */
export async function revokePartnership(db: Db, partnershipId: string) {
  unwrap(await db.rpc("revoke_accountability_partner", { p_partnership_id: partnershipId }), {
    "42501": ["NOT_FOUND", "Partnership not found"],
  });
}

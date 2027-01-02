import { z } from "zod";

import { unwrap } from "../../lib/errors/db-error.ts";
import type { Db } from "../../lib/supabase/types.ts";
import { uuid } from "../../lib/validation/parse.ts";
import { requireRole } from "../families/service.ts";

export const quotaQuerySchema = z.strictObject({ familyId: uuid.optional() });

/** Read-only view of get_quota_status(). Over-quota resources are preserved, only additions stop. */
export async function getQuota(db: Db, userId: string, familyId?: string) {
  if (familyId) await requireRole(db, userId, familyId);
  const rows = unwrap(await db.rpc("get_quota_status", familyId ? { p_family_id: familyId } : {})) ?? [];
  return rows.map((row) => ({
    resource: row.resource,
    plan: row.plan_code,
    used: row.used,
    limit: row.max_allowed,
    overQuota: row.over_quota,
    canAdd: row.can_add,
  }));
}

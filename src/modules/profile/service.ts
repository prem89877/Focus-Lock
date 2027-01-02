import { z } from "zod";

import { AppError } from "../../lib/errors/app-error.ts";
import { unwrap } from "../../lib/errors/db-error.ts";
import type { Db } from "../../lib/supabase/types.ts";

function isTimezone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export const updateProfileSchema = z
  .strictObject({
    displayName: z.string().trim().min(1).max(100).nullable().optional(),
    timezone: z.string().min(1).max(64).refine(isTimezone, "Unknown time zone").optional(),
  })
  .refine((data) => data.displayName !== undefined || data.timezone !== undefined, "Nothing to update");

const COLUMNS = "id, email, display_name, timezone, created_at, updated_at";

type Row = {
  id: string;
  email: string | null;
  display_name: string | null;
  timezone: string;
  created_at: string;
  updated_at: string;
};

const toProfile = (row: Row) => ({
  id: row.id,
  email: row.email,
  displayName: row.display_name,
  timezone: row.timezone,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

/** The signup trigger creates profiles; ensure_my_profile() is its repair path. */
export async function getProfile(db: Db, userId: string) {
  const select = async () => unwrap(await db.from("profiles").select(COLUMNS).eq("id", userId).maybeSingle());
  let row = await select();
  if (!row) {
    unwrap(await db.rpc("ensure_my_profile"));
    row = await select();
  }
  if (!row) throw new AppError("NOT_FOUND", "Profile not found");
  return toProfile(row);
}

export async function updateProfile(db: Db, userId: string, input: z.infer<typeof updateProfileSchema>) {
  const changes = {
    ...(input.displayName !== undefined && { display_name: input.displayName }),
    ...(input.timezone !== undefined && { timezone: input.timezone }),
  };
  const row = unwrap(await db.from("profiles").update(changes).eq("id", userId).select(COLUMNS).maybeSingle());
  if (!row) throw new AppError("NOT_FOUND", "Profile not found");
  return toProfile(row);
}

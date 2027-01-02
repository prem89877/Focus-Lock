import { z } from "zod";

import { pageShape, toPage, type Page } from "../../lib/api/pagination.ts";
import { AppError } from "../../lib/errors/app-error.ts";
import { unwrap } from "../../lib/errors/db-error.ts";
import type { Db } from "../../lib/supabase/types.ts";

export const listEntriesSchema = z.strictObject({
  ...pageShape,
  type: z.enum(["domain", "app"]).optional(),
});

const COLUMNS = "id, code, name, description";

type CategoryRow = { id: string; code: string; name: string; description: string | null };

const toCategory = (row: CategoryRow) => ({
  id: row.id,
  code: row.code,
  name: row.name,
  description: row.description,
});

/** Categories are system managed: there is deliberately no write path here. */
export async function listCategories(db: Db, page: Page) {
  const rows = unwrap(
    await db
      .from("blocking_categories")
      .select(COLUMNS)
      .eq("is_active", true)
      .order("code", { ascending: true })
      .range(page.offset, page.offset + page.limit),
  );
  return toPage(rows, page, toCategory);
}

export async function getCategory(db: Db, categoryId: string) {
  const row = unwrap(
    await db.from("blocking_categories").select(COLUMNS).eq("id", categoryId).eq("is_active", true).maybeSingle(),
  );
  if (!row) throw new AppError("NOT_FOUND", "Category not found");
  return toCategory(row);
}

export async function listCategoryEntries(db: Db, categoryId: string, q: z.infer<typeof listEntriesSchema>) {
  await getCategory(db, categoryId);
  let query = db
    .from("category_entries")
    .select("id, entry_type, domain, platform_id, app_identifier")
    .eq("category_id", categoryId);
  if (q.type) query = query.eq("entry_type", q.type);
  const rows = unwrap(await query.order("id", { ascending: true }).range(q.offset, q.offset + q.limit));
  const platforms = unwrap(await db.from("platforms").select("id, code")) ?? [];
  const codes = new Map(platforms.map((p) => [p.id, p.code]));
  return toPage(rows, q, (row) => ({
    id: row.id,
    type: row.entry_type,
    domain: row.domain,
    platform: row.platform_id ? (codes.get(row.platform_id) ?? null) : null,
    appIdentifier: row.app_identifier,
  }));
}

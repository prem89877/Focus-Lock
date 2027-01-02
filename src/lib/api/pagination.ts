import { z } from "zod";

export const pageShape = {
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(10_000).default(0),
};
export const pageSchema = z.strictObject(pageShape);
export type Page = z.infer<typeof pageSchema>;

/** Query with range(offset, offset + limit): one extra row tells whether another page exists. */
export function toPage<R, T>(rows: R[] | null, page: Page, map: (row: R) => T) {
  const all = rows ?? [];
  return {
    items: all.slice(0, page.limit).map(map),
    limit: page.limit,
    offset: page.offset,
    hasMore: all.length > page.limit,
  };
}

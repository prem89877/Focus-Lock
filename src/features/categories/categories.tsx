"use client";

import Link from "next/link";
import { useState } from "react";

import { Badge, Empty, ErrorState, Loading } from "../../components/ui/states.tsx";
import { useResource } from "../../hooks/use-resource.ts";
import { getCategory, listCategories, listCategoryEntries, listRules, listTargets } from "../../services/focus.ts";
import { platformLabel } from "../app/status.ts";

// Categories are system managed: the backend has no write route, so there are no edit controls.
export function CategoryList() {
  const categories = useResource("categories", listCategories);
  return (
    <>
      <h1>Categories</h1>
      <p className="muted">Categories are managed by FocusLock. Add one to a blocking rule to use it.</p>
      {categories.error && <ErrorState error={categories.error} retry={categories.reload} />}
      {categories.loading && !categories.data && <Loading label="Loading categories" />}
      {categories.data?.items.length === 0 && <Empty title="No categories are available yet" />}
      <div className="grid">
        {categories.data?.items.map((category) => (
          <section className="card" key={category.id}>
            <h2><Link href={`/dashboard/categories/${category.id}`}>{category.name}</Link></h2>
            <p>{category.description ?? "No description."}</p>
            <div className="row">
              <Badge tone="idle">System</Badge>
              <Badge tone="ok">Available</Badge>
            </div>
          </section>
        ))}
      </div>
    </>
  );
}

export function CategoryDetail({ categoryId }: { categoryId: string }) {
  const [offset, setOffset] = useState(0);
  const category = useResource(`category:${categoryId}`, () => getCategory(categoryId));
  const entries = useResource(`entries:${categoryId}:${offset}`, () => listCategoryEntries(categoryId, offset));
  const related = useResource(`category-rules:${categoryId}`, async () => {
    const rules = (await listRules()).items;
    const found: typeof rules = [];
    for (const rule of rules) {
      if ((await listTargets(rule.id)).some((t) => t.categoryId === categoryId)) found.push(rule);
    }
    return found;
  });

  if (category.error) return <ErrorState error={category.error} retry={category.reload} />;
  if (!category.data) return <Loading />;

  return (
    <>
      <h1>{category.data.name}</h1>
      <p>{category.data.description ?? "No description."}</p>
      <div className="row">
        <Link className="button" href={`/dashboard/rules/new?category=${categoryId}`}>Create rule with this category</Link>
      </div>

      <section className="card">
        <h2>Entries</h2>
        {entries.error && <ErrorState error={entries.error} retry={entries.reload} />}
        {entries.loading && !entries.data && <Loading />}
        {entries.data?.items.length === 0 && <p className="muted">This category has no entries.</p>}
        <ul className="list">
          {entries.data?.items.map((entry) => (
            <li className="item" key={entry.id}>
              {entry.type === "domain" ? entry.domain : `${entry.appIdentifier} (${platformLabel(entry.platform)})`}
              <span className="muted">{entry.type === "domain" ? "Website" : "Application"}</span>
            </li>
          ))}
        </ul>
        {entries.data && (offset > 0 || entries.data.hasMore) && (
          <div className="row between">
            <button type="button" className="button secondary" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - 25))}>
              Previous
            </button>
            <button type="button" className="button secondary" disabled={!entries.data.hasMore} onClick={() => setOffset(offset + 25)}>
              Next
            </button>
          </div>
        )}
      </section>

      <section className="card">
        <h2>Rules using this category</h2>
        {related.error && <ErrorState error={related.error} retry={related.reload} />}
        {related.loading && !related.data && <Loading />}
        {related.data?.length === 0 && <p className="muted">None of your visible rules use it.</p>}
        <ul className="list">
          {related.data?.map((rule) => (
            <li className="item" key={rule.id}>
              <Link href={`/dashboard/rules/${rule.id}`}>{rule.name}</Link>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}

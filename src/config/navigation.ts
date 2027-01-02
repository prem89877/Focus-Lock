// Sidebar order from the Phase 2 brief. `ready: false` sections are placeholders only.
export const NAV = [
  { slug: "", label: "Dashboard", ready: true },
  { slug: "devices", label: "Devices", ready: true },
  { slug: "rules", label: "Blocking Rules", ready: true },
  { slug: "categories", label: "Categories", ready: true },
  { slug: "family", label: "Family", ready: false },
  { slug: "accountability", label: "Accountability", ready: false },
  { slug: "unlock-requests", label: "Unlock Requests", ready: false },
  { slug: "subscriptions", label: "Subscriptions", ready: false },
  { slug: "activity", label: "Activity Logs", ready: false },
  { slug: "settings", label: "Settings", ready: false },
] as const;

export const navHref = (slug: string) => (slug ? `/dashboard/${slug}` : "/dashboard");

export const isActive = (pathname: string, slug: string) =>
  slug ? pathname === navHref(slug) || pathname.startsWith(`${navHref(slug)}/`) : pathname === "/dashboard";

export function breadcrumbs(pathname: string): { label: string; href: string }[] {
  const [, slug, leaf] = pathname.split("/").filter(Boolean);
  const crumbs = [{ label: "Dashboard", href: "/dashboard" }];
  const section = NAV.find((item) => item.slug && item.slug === slug);
  if (section) crumbs.push({ label: section.label, href: navHref(section.slug) });
  if (section && leaf) crumbs.push({ label: leaf === "new" ? "New" : "Details", href: pathname });
  return crumbs;
}

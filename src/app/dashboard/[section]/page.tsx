import Link from "next/link";
import { notFound } from "next/navigation";

import { NAV } from "../../../config/navigation.ts";

type Props = { params: Promise<{ section: string }> };

const findPlaceholder = (slug: string) => NAV.find((item) => !item.ready && item.slug === slug);

export async function generateMetadata({ params }: Props) {
  const section = findPlaceholder((await params).section);
  return { title: `${section?.label ?? "Not found"} · FocusLock` };
}

export default async function PlaceholderPage({ params }: Props) {
  const section = findPlaceholder((await params).section);
  if (!section) notFound();
  return (
    <div className="card state">
      <h1>{section.label}</h1>
      <p>This section is not built yet. It arrives in a later phase.</p>
      <Link className="button secondary" href="/dashboard">Back to dashboard</Link>
    </div>
  );
}

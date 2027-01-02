import { redirect } from "next/navigation";

import { ROUTES } from "../../../../config/routes.ts";
import { getSessionUser } from "../../../../features/auth/session.ts";
import { RuleCreate } from "../../../../features/rules/rule-create.tsx";

export const metadata = { title: "New rule · FocusLock" };

export default async function NewRulePage({ searchParams }: { searchParams: Promise<{ category?: string | string[] }> }) {
  const [{ category }, user] = await Promise.all([searchParams, getSessionUser()]);
  if (!user) redirect(ROUTES.login);
  return <RuleCreate userId={user.id} initialCategory={typeof category === "string" ? category : ""} />;
}

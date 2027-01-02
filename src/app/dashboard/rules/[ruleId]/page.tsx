import { redirect } from "next/navigation";

import { ROUTES } from "../../../../config/routes.ts";
import { getSessionUser } from "../../../../features/auth/session.ts";
import { RuleDetail } from "../../../../features/rules/rule-detail.tsx";

export const metadata = { title: "Rule · FocusLock" };

export default async function RulePage({
  params,
  searchParams,
}: {
  params: Promise<{ ruleId: string }>;
  searchParams: Promise<{ created?: string }>;
}) {
  const [{ ruleId }, { created }, user] = await Promise.all([params, searchParams, getSessionUser()]);
  if (!user) redirect(ROUTES.login);
  return <RuleDetail ruleId={ruleId} userId={user.id} created={created === "1"} />;
}

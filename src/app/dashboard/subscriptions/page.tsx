import { redirect } from "next/navigation";

import { ROUTES } from "../../../config/routes.ts";
import { getSessionUser } from "../../../features/auth/session.ts";
import { SubscriptionsPage } from "../../../features/subscriptions/subscriptions-page.tsx";

export const metadata = { title: "Subscriptions · FocusLock" };

export default async function Page() {
  const user = await getSessionUser();
  if (!user) redirect(ROUTES.login);
  return <SubscriptionsPage userId={user.id} email={user.email ?? ""} />;
}

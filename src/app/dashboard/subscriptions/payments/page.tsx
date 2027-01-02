import { redirect } from "next/navigation";

import { ROUTES } from "../../../../config/routes.ts";
import { getSessionUser } from "../../../../features/auth/session.ts";
import { PaymentsPage } from "../../../../features/subscriptions/payments-page.tsx";

export const metadata = { title: "Payments · FocusLock" };

export default async function Page() {
  const user = await getSessionUser();
  if (!user) redirect(ROUTES.login);
  return <PaymentsPage userId={user.id} />;
}

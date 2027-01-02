import { redirect } from "next/navigation";

import { ROUTES } from "../../../config/routes.ts";
import { getSessionUser } from "../../../features/auth/session.ts";
import { FamilyPage } from "../../../features/family/family-page.tsx";

export const metadata = { title: "Family · FocusLock" };

export default async function Page() {
  const user = await getSessionUser();
  if (!user) redirect(ROUTES.login);
  return <FamilyPage userId={user.id} />;
}

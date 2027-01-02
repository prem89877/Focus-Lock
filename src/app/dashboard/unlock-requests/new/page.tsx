import { redirect } from "next/navigation";

import { ROUTES } from "../../../../config/routes.ts";
import { getSessionUser } from "../../../../features/auth/session.ts";
import { UnlockCreate } from "../../../../features/unlocks/unlock-create.tsx";

export const metadata = { title: "Request unlock · FocusLock" };

export default async function Page() {
  const user = await getSessionUser();
  if (!user) redirect(ROUTES.login);
  return <UnlockCreate userId={user.id} />;
}

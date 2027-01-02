import { redirect } from "next/navigation";

import { ROUTES } from "../../../../config/routes.ts";
import { getSessionUser } from "../../../../features/auth/session.ts";
import { DeviceDetail } from "../../../../features/devices/device-detail.tsx";

export const metadata = { title: "Device · FocusLock" };

export default async function DevicePage({ params }: { params: Promise<{ deviceId: string }> }) {
  const [{ deviceId }, user] = await Promise.all([params, getSessionUser()]);
  if (!user) redirect(ROUTES.login);
  return <DeviceDetail deviceId={deviceId} userId={user.id} />;
}

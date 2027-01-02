import { Approvals } from "../../../../features/unlocks/approvals.tsx";

export const metadata = { title: "Emergency approvals · FocusLock" };

export default function Page() {
  return <Approvals kind="family" />;
}

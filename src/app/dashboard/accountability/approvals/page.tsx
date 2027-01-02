import { Approvals } from "../../../../features/unlocks/approvals.tsx";

export const metadata = { title: "Partner approvals · FocusLock" };

export default function Page() {
  return <Approvals kind="partner" />;
}

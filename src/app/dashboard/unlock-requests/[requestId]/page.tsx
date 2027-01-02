import { UnlockDetailView } from "../../../../features/unlocks/unlock-detail.tsx";

export const metadata = { title: "Unlock request · FocusLock" };

export default async function Page({ params }: { params: Promise<{ requestId: string }> }) {
  const { requestId } = await params;
  return <UnlockDetailView requestId={requestId} />;
}

import Link from "next/link";

import { ROUTES } from "../../../config/routes.ts";
import { ResetPasswordForm } from "../../../features/auth/forms.tsx";
import { getSessionUser } from "../../../features/auth/session.ts";

export const metadata = { title: "New password · FocusLock" };

export default async function ResetPasswordPage() {
  const user = await getSessionUser();
  return (
    <>
      <h1>Choose a new password</h1>
      {user ? (
        <ResetPasswordForm />
      ) : (
        <>
          <p className="notice error">This reset link is invalid or has expired.</p>
          <Link href={ROUTES.forgotPassword}>Request a new link</Link>
        </>
      )}
    </>
  );
}

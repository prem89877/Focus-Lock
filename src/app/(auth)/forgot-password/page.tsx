import { redirect } from "next/navigation";

import { ROUTES } from "../../../config/routes.ts";
import { ForgotPasswordForm } from "../../../features/auth/forms.tsx";
import { getSessionUser } from "../../../features/auth/session.ts";

export const metadata = { title: "Forgot password · FocusLock" };

export default async function ForgotPasswordPage() {
  if (await getSessionUser()) redirect(ROUTES.dashboard);
  return (
    <>
      <h1>Reset your password</h1>
      <ForgotPasswordForm />
    </>
  );
}

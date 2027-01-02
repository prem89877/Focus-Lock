import { redirect } from "next/navigation";

import { ROUTES } from "../../../config/routes.ts";
import { SignupForm } from "../../../features/auth/forms.tsx";
import { getSessionUser } from "../../../features/auth/session.ts";

export const metadata = { title: "Create account · FocusLock" };

export default async function SignupPage() {
  if (await getSessionUser()) redirect(ROUTES.dashboard);
  return (
    <>
      <h1>Create your account</h1>
      <SignupForm />
    </>
  );
}

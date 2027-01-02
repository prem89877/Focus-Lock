"use client";

import Link from "next/link";

import { Field } from "../../components/ui/field.tsx";
import { ROUTES } from "../../config/routes.ts";
import { useAuthForm } from "../../hooks/use-auth-form.ts";
import { googleSignInUrl, login, register, requestPasswordReset, updatePassword } from "../../services/auth.ts";
import { forgotForm, loginForm, resetForm, signupForm } from "./schemas.ts";

const Alert = ({ message }: { message: string | null }) =>
  message ? (
    <p className="notice error" role="alert">
      {message}
    </p>
  ) : null;

const Done = ({ message }: { message: string }) => (
  <p className="notice success" role="status">
    {message}
  </p>
);

const Submit = ({ pending, label, busy }: { pending: boolean; label: string; busy: string }) => (
  <button className="button" type="submit" disabled={pending}>
    {pending ? busy : label}
  </button>
);

const Google = ({ next }: { next: string }) => (
  <a className="button secondary" href={googleSignInUrl(next)}>
    Continue with Google
  </a>
);

export function LoginForm({ next, notice }: { next: string; notice: string | null }) {
  const form = useAuthForm(loginForm, async (data) => {
    await login(data);
    window.location.assign(next);
    // Keep the button disabled while the browser navigates.
    await new Promise(() => {});
  });
  return (
    <form method="post" onSubmit={form.onSubmit} noValidate>
      <Alert message={form.failure ?? notice} />
      <Field label="Email" name="email" type="email" autoComplete="email" error={form.errors.email} />
      <Field label="Password" name="password" type="password" autoComplete="current-password" error={form.errors.password} />
      <Link href={ROUTES.forgotPassword}>Forgot password?</Link>
      <Submit pending={form.pending} label="Sign in" busy="Signing in…" />
      <Google next={next} />
      <p>
        New to FocusLock? <Link href={ROUTES.signup}>Create an account</Link>
      </p>
    </form>
  );
}

export function SignupForm() {
  const form = useAuthForm(signupForm, async (data) => (await register(data)).message);
  if (form.success) return <Done message={form.success} />;
  return (
    <form method="post" onSubmit={form.onSubmit} noValidate>
      <Alert message={form.failure} />
      <Field label="Email" name="email" type="email" autoComplete="email" error={form.errors.email} />
      <Field label="Password" name="password" type="password" autoComplete="new-password" error={form.errors.password} />
      <Field label="Confirm password" name="confirmPassword" type="password" autoComplete="new-password" error={form.errors.confirmPassword} />
      <Submit pending={form.pending} label="Create account" busy="Creating account…" />
      <Google next={ROUTES.dashboard} />
      <p>
        Already have an account? <Link href={ROUTES.login}>Sign in</Link>
      </p>
    </form>
  );
}

export function ForgotPasswordForm() {
  const form = useAuthForm(forgotForm, async (data) => (await requestPasswordReset(data)).message);
  return (
    <form method="post" onSubmit={form.onSubmit} noValidate>
      <Alert message={form.failure} />
      {form.success && <Done message={form.success} />}
      <Field label="Email" name="email" type="email" autoComplete="email" error={form.errors.email} />
      <Submit pending={form.pending} label="Send reset link" busy="Sending…" />
      <Link href={ROUTES.login}>Back to sign in</Link>
    </form>
  );
}

export function ResetPasswordForm() {
  const form = useAuthForm(resetForm, async (data) => (await updatePassword(data)).message);
  if (form.success) {
    return (
      <>
        <Done message={form.success} />
        <a className="button" href={ROUTES.dashboard}>
          Go to dashboard
        </a>
      </>
    );
  }
  return (
    <form method="post" onSubmit={form.onSubmit} noValidate>
      <Alert message={form.failure} />
      <Field label="New password" name="password" type="password" autoComplete="new-password" error={form.errors.password} />
      <Field label="Confirm password" name="confirmPassword" type="password" autoComplete="new-password" error={form.errors.confirmPassword} />
      <Submit pending={form.pending} label="Save new password" busy="Saving…" />
      <Link href={ROUTES.forgotPassword}>Request a new link</Link>
    </form>
  );
}

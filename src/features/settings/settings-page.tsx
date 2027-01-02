"use client";

import Link from "next/link";
import { useState, useSyncExternalStore, type FormEvent } from "react";

import { Field } from "../../components/ui/field.tsx";
import { ErrorState, Feedback, Loading } from "../../components/ui/states.tsx";
import { ThemeToggle } from "../../components/ui/theme-toggle.tsx";
import { useAction, useResource } from "../../hooks/use-resource.ts";
import { requestPasswordReset } from "../../services/auth.ts";
import { getProfile, updateProfile, type Profile } from "../../services/billing.ts";
import { providerLabel } from "../app/billing-status.ts";
import { formatTime } from "../app/status.ts";
import { LogoutButton } from "../auth/logout-button.tsx";

const subscribe = () => () => {};

function ProfileForm({ profile, onSaved }: { profile: Profile; onSaved: () => void }) {
  const [name, setName] = useState(profile.displayName ?? "");
  const [timezone, setTimezone] = useState(profile.timezone);
  const action = useAction();
  const changed = name.trim() !== (profile.displayName ?? "") || timezone.trim() !== profile.timezone;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void action.run(async () => {
      await updateProfile({ displayName: name.trim() || null, timezone: timezone.trim() });
      onSaved();
      return "Profile saved.";
    });
  };

  return (
    <form className="card" id="profile" onSubmit={submit}>
      <h2>Account profile</h2>
      <Field label="Display name" value={name} maxLength={100} autoComplete="name" onChange={(e) => setName(e.target.value)} error={action.error?.fields.displayName} />
      <Field label="Time zone" value={timezone} required maxLength={64} list="timezones" onChange={(e) => setTimezone(e.target.value)} error={action.error?.fields.timezone} />
      <datalist id="timezones">
        {Intl.supportedValuesOf("timeZone").map((zone) => (
          <option key={zone} value={zone} />
        ))}
      </datalist>
      <Field label="Email" type="email" value={profile.email ?? ""} readOnly />
      <span className="muted">Your email address cannot be changed here.</span>
      <button type="submit" className="button" disabled={action.pending || !changed || !timezone.trim()}>
        {action.pending ? "Saving…" : "Save profile"}
      </button>
      <Feedback error={action.error} message={action.message} />
    </form>
  );
}

type Props = { email: string; providers: string[]; emailVerified: boolean; lastSignInAt: string | null };

export function SettingsPage({ email, providers, emailVerified, lastSignInAt }: Props) {
  const profile = useResource("profile", getProfile);
  const reset = useAction();
  // Local times are formatted only in the browser: the server's time zone may differ.
  const inBrowser = useSyncExternalStore(subscribe, () => true, () => false);

  return (
    <>
      <h1>Settings</h1>
      <nav className="row" aria-label="Settings sections">
        <a className="button tertiary" href="#profile">Profile</a>
        <a className="button tertiary" href="#security">Security</a>
        <a className="button tertiary" href="#appearance">Appearance</a>
        <a className="button tertiary" href="#billing">Billing</a>
        <a className="button tertiary" href="#account">Account</a>
      </nav>

      {profile.error && <ErrorState error={profile.error} retry={profile.reload} />}
      {!profile.data && !profile.error && <Loading label="Loading profile" />}
      {profile.data && <ProfileForm key={profile.data.updatedAt} profile={profile.data} onSaved={profile.reload} />}

      <section className="card" id="security">
        <h2>Account security</h2>
        <dl className="facts">
          <div><dt>Sign-in methods</dt><dd>{providers.length ? providers.map(providerLabel).join(", ") : "Not reported"}</dd></div>
          <div><dt>Email</dt><dd>{emailVerified ? "Verified" : "Not verified"}</dd></div>
          <div><dt>Last sign-in</dt><dd>{inBrowser ? formatTime(lastSignInAt, "Not reported") : "…"}</dd></div>
        </dl>
        <p className="muted">
          To change or set a password, we email you a link. Open it in this browser and choose the new password. Other
          sessions are then signed out.
        </p>
        <button
          type="button"
          className="button secondary"
          disabled={reset.pending || !email}
          onClick={() => void reset.run(async () => (await requestPasswordReset({ email })).message)}
        >
          {reset.pending ? "Sending…" : "Email me a password link"}
        </button>
        <Feedback error={reset.error} message={reset.message} />
      </section>

      <section className="card" id="appearance">
        <h2>Appearance</h2>
        <div><ThemeToggle /></div>
        <span className="muted">Saved in this browser. System follows your device.</span>
      </section>

      <section className="card" id="billing">
        <h2>Subscription and billing</h2>
        <div className="row">
          <Link className="button secondary" href="/dashboard/subscriptions">Manage subscriptions</Link>
          <Link className="button secondary" href="/dashboard/subscriptions/payments">View payments</Link>
        </div>
      </section>

      <section className="card" id="account">
        <h2>Account management</h2>
        {profile.data && <span className="muted">Member since {formatTime(profile.data.createdAt)}</span>}
        <LogoutButton />
        <span className="muted">Account deletion and notification preferences are not available in the app yet.</span>
      </section>
    </>
  );
}

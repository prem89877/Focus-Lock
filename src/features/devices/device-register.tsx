"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";

import { Confirm, ErrorState, Feedback, Loading, QuotaList, Select } from "../../components/ui/states.tsx";
import { useAction, useResource } from "../../hooks/use-resource.ts";
import { getQuota, registerDevice } from "../../services/focus.ts";
import { platformLabel, PLATFORMS } from "../app/status.ts";

export function DeviceRegister() {
  const quota = useResource("register-quota", () => getQuota());
  const action = useAction();
  const [platform, setPlatform] = useState("android");
  const [name, setName] = useState("");
  const [appVersion, setAppVersion] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [created, setCreated] = useState<string | null>(null);
  const full = quota.data?.find((q) => q.resource === "personal_devices")?.canAdd === false;

  function review(event: FormEvent) {
    event.preventDefault();
    if (name.trim()) setConfirming(true);
  }

  async function submit() {
    await action.run(async () => {
      const result = await registerDevice({
        platform,
        name: name.trim(),
        ...(appVersion.trim() && { appVersion: appVersion.trim() }),
      });
      setCreated(result.data.deviceId);
    });
    setConfirming(false);
    quota.reload();
  }

  if (created) {
    return (
      <div className="card state">
        <h1>Device registered</h1>
        <p role="status">{name.trim()} is on your account.</p>
        <p className="muted">
          It is not protected yet. Blocking starts only after a FocusLock client on the device receives and applies a policy.
        </p>
        <div className="row">
          <Link className="button" href={`/dashboard/devices/${created}`}>View device</Link>
          <Link className="button secondary" href="/dashboard/devices">All devices</Link>
        </div>
      </div>
    );
  }

  return (
    <>
      <h1>Add device</h1>
      {quota.error && <ErrorState error={quota.error} retry={quota.reload} />}
      {quota.loading && !quota.data && <Loading />}
      {quota.data && (
        <section className="card">
          <QuotaList quotas={quota.data} resources={["personal_devices"]} />
        </section>
      )}
      <section className="card">
        <p className="muted">New devices are personal devices and count against your personal plan.</p>
        <form onSubmit={review}>
          <Select label="Platform" value={platform} onChange={setPlatform}
            options={Object.entries(PLATFORMS).map(([code, p]): [string, string] => [code, p.label])} />
          <div className="field">
            <label htmlFor="device-name">Device name</label>
            <div className="control">
              <input id="device-name" required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
            </div>
          </div>
          <div className="field">
            <label htmlFor="app-version">App version (optional)</label>
            <div className="control">
              <input id="app-version" maxLength={50} value={appVersion} onChange={(e) => setAppVersion(e.target.value)} />
            </div>
          </div>
          <Feedback error={action.error} message={null} />
          <button className="button" disabled={full || action.pending || !name.trim()}>
            Register device
          </button>
          {full && <p className="notice">Your personal device limit is reached. Revoke a device you no longer use to add another.</p>}
        </form>
      </section>
      <Confirm open={confirming} title="Register this device?" action="Register" pending={action.pending}
        onConfirm={submit} onClose={() => setConfirming(false)}>
        <p>{name.trim()} ({platformLabel(platform)})</p>
      </Confirm>
    </>
  );
}

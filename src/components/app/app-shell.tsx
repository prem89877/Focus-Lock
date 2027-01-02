"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, type ReactNode } from "react";

import { breadcrumbs, isActive, NAV, navHref } from "../../config/navigation.ts";
import { LogoutButton } from "../../features/auth/logout-button.tsx";
import { deviceHealth } from "../../features/app/status.ts";
import { useResource } from "../../hooks/use-resource.ts";
import { listDevices, listDeviceSync } from "../../services/focus.ts";
import { ThemeToggle } from "../ui/theme-toggle.tsx";

function Links({ pathname, onPick }: { pathname: string; onPick?: () => void }) {
  return (
    <ul className="nav">
      {NAV.map((item) => (
        <li key={item.slug}>
          <Link href={navHref(item.slug)} aria-current={isActive(pathname, item.slug) ? "page" : undefined} onClick={onPick}>
            {item.label}
            {!item.ready && <small>Later</small>}
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** Device state for the top bar. Alerts are derived from device data: there is no notification API. */
function DeviceIndicator({ pathname }: { pathname: string }) {
  const { data, error } = useResource("shell-devices", async () => {
    const [devices, sync] = await Promise.all([listDevices(), listDeviceSync()]);
    return { devices: devices.items, sync: new Map(sync.map((s) => [s.deviceId, s])) };
  }, 60_000);
  if (error && !data) return <span className="indicator">Device status unavailable</span>;
  if (!data) return <span className="indicator">Checking devices…</span>;
  const active = data.devices.filter((d) => d.status === "active");
  const states = active.map((d) => ({ device: d, health: deviceHealth(d, data.sync.get(d.id)) }));
  const applied = states.filter((s) => s.health.key === "applied").length;
  const alerts = states.filter((s) => s.health.tone === "bad");
  return (
    <>
      <Link className="indicator" href="/dashboard/devices">
        {active.length === 0 ? "No devices" : `${applied} of ${active.length} devices applied`}
      </Link>
      {/* Keyed by path so the menu closes after following a link. */}
      <details className="menu" key={pathname}>
        <summary>Alerts ({alerts.length})</summary>
        <div className="popover glass">
          {alerts.length === 0 ? (
            <p>No device problems reported.</p>
          ) : (
            alerts.map(({ device, health }) => (
              <Link key={device.id} href={`/dashboard/devices/${device.id}`}>
                {device.name}: {health.label}
              </Link>
            ))
          )}
        </div>
      </details>
    </>
  );
}

export function AppShell({ email, children }: { email: string; children: ReactNode }) {
  const pathname = usePathname();
  const drawer = useRef<HTMLDialogElement>(null);
  const close = () => drawer.current?.close();
  const crumbs = breadcrumbs(pathname);

  // The drawer is hidden by CSS on wide screens; left open it would keep the page inert.
  useEffect(() => {
    const wide = matchMedia("(min-width: 861px)");
    const update = () => {
      if (wide.matches) drawer.current?.close();
    };
    wide.addEventListener("change", update);
    return () => wide.removeEventListener("change", update);
  }, []);

  return (
    <div className="app">
      <a className="skip" href="#content">
        Skip to content
      </a>
      <aside className="sidebar glass">
        <p className="brand">FocusLock</p>
        <nav aria-label="Main">
          <Links pathname={pathname} />
        </nav>
      </aside>
      <dialog ref={drawer} className="drawer glass" aria-label="Navigation">
        <div className="row between">
          <p className="brand">FocusLock</p>
          <button type="button" className="button secondary" onClick={close}>
            Close
          </button>
        </div>
        <nav aria-label="Main">
          <Links pathname={pathname} onPick={close} />
        </nav>
      </dialog>
      <div className="content">
        <header className="topbar glass">
          <button type="button" className="button secondary menu-button" onClick={() => drawer.current?.showModal()}>
            Menu
          </button>
          <DeviceIndicator pathname={pathname} />
          <details className="menu push">
            <summary>Account</summary>
            <div className="popover glass">
              <p className="muted">{email}</p>
              <ThemeToggle />
              <LogoutButton />
            </div>
          </details>
        </header>
        <main id="content">
          {crumbs.length > 1 && (
            <nav className="crumbs" aria-label="Breadcrumb">
              <ol>
                {crumbs.map((crumb, index) => (
                  <li key={crumb.href}>
                    {index === crumbs.length - 1 ? <span aria-current="page">{crumb.label}</span> : <Link href={crumb.href}>{crumb.label}</Link>}
                  </li>
                ))}
              </ol>
            </nav>
          )}
          {children}
        </main>
      </div>
    </div>
  );
}

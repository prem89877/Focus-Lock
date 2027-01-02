"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { ApiError } from "../services/api-client.ts";

const asApiError = (error: unknown) =>
  error instanceof ApiError ? error : new ApiError("UNKNOWN", "Something went wrong. Try again.", 0);

function toLogin() {
  // A full load on purpose: an expired session must drop all client state.
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination
  window.location.assign(`/login?next=${encodeURIComponent(window.location.pathname)}`);
}

/**
 * Loads once per key and on reload(). Old data stays visible while the same key reloads.
 * `pollMs` refreshes while the tab is visible.
 */
export function useResource<T>(key: string, load: () => Promise<T>, pollMs = 0) {
  const [version, setVersion] = useState(0);
  const [state, setState] = useState<{ key: string; version: number; data?: T; error?: ApiError }>({ key: "", version: -1 });
  const loader = useRef(load);
  useEffect(() => {
    loader.current = load;
  });

  useEffect(() => {
    let live = true;
    loader.current().then(
      (data) => {
        if (live) setState({ key, version, data });
      },
      (error: unknown) => {
        if (!live) return;
        const failure = asApiError(error);
        if (failure.status === 401) return toLogin();
        setState((old) => ({ key, version, data: old.key === key ? old.data : undefined, error: failure }));
      },
    );
    return () => {
      live = false;
    };
  }, [key, version]);

  const reload = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    if (!pollMs) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") reload();
    }, pollMs);
    return () => clearInterval(timer);
  }, [pollMs, reload]);

  const current = state.key === key;
  return {
    data: current ? state.data : undefined,
    error: current ? state.error : undefined,
    loading: !current || state.version !== version,
    reload,
  };
}

/** Runs one write at a time, so a double tap never submits twice. */
export function useAction() {
  const busy = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const run = useCallback(async (work: () => Promise<string | void>): Promise<boolean> => {
    if (busy.current) return false;
    busy.current = true;
    setPending(true);
    setError(null);
    setMessage(null);
    let ok = false;
    try {
      const done = await work();
      if (done) setMessage(done);
      ok = true;
    } catch (failure) {
      const apiError = asApiError(failure);
      if (apiError.status === 401) toLogin();
      setError(apiError);
    }
    busy.current = false;
    setPending(false);
    return ok;
  }, []);

  return { run, pending, error, message };
}

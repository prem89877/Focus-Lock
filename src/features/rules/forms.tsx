"use client";

import { useState } from "react";

import { Select } from "../../components/ui/states.tsx";
import type { Category, ScheduleInput } from "../../services/focus.ts";
import { dayName } from "../app/status.ts";
import { parseSchedule, parseTarget, type TargetInput } from "./drafts.ts";

type Existing = Parameters<typeof parseTarget>[1];

/** Returns true when the target was accepted, which clears the inputs. */
export function TargetForm({
  categories,
  existing,
  pending,
  initialCategory = "",
  onAdd,
}: {
  categories: Category[];
  existing: Existing;
  pending: boolean;
  initialCategory?: string;
  onAdd: (target: TargetInput) => Promise<boolean> | boolean;
}) {
  const [type, setType] = useState(initialCategory ? "category" : "domain");
  const [value, setValue] = useState("");
  const [categoryId, setCategoryId] = useState(initialCategory);
  const [platform, setPlatform] = useState("android");
  const [error, setError] = useState("");

  async function add() {
    const draft =
      type === "domain"
        ? { type, domain: value }
        : type === "category"
          ? { type, categoryId }
          : { type, platform, appIdentifier: value };
    const result = parseTarget(draft, existing);
    if (!result.ok) return setError(type === "category" && !categoryId ? "Choose a category" : result.message);
    setError("");
    if (await onAdd(result.value)) {
      setValue("");
      setCategoryId("");
    }
  }

  return (
    <div className="card">
      <Select label="Target type" value={type} onChange={(next) => { setType(next); setValue(""); setError(""); }}
        options={[["domain", "Website"], ["category", "Category"], ["app", "Application"]]} />
      {type === "category" ? (
        <Select label="Category" value={categoryId} onChange={setCategoryId}
          options={[["", "Choose a category"], ...categories.map((c): [string, string] => [c.id, c.name])]} />
      ) : (
        <>
          {type === "app" && (
            <Select label="App platform" value={platform} onChange={setPlatform}
              options={[["android", "Android"], ["macos", "macOS"], ["windows", "Windows"]]} />
          )}
          <label className="field">
            <span>{type === "domain" ? "Domain, for example example.com" : platform === "windows" ? "Executable name or app ID" : "Package or bundle identifier"}</span>
            <span className="control">
              <input value={value} maxLength={300} autoCapitalize="none" autoCorrect="off" aria-invalid={!!error}
                onChange={(e) => setValue(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void add(); } }} />
            </span>
          </label>
        </>
      )}
      {error && <p className="field-error" role="alert">{error}</p>}
      <div className="row">
        <button type="button" className="button secondary" disabled={pending} onClick={() => void add()}>Add target</button>
      </div>
    </div>
  );
}

export function ScheduleForm({
  initial,
  pending,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  initial?: ScheduleInput;
  pending: boolean;
  submitLabel: string;
  onSubmit: (schedule: ScheduleInput) => Promise<boolean> | boolean;
  onCancel?: () => void;
}) {
  // Rendered only after data has loaded in the browser, so the local zone is safe to read here.
  const [draft, setDraft] = useState<ScheduleInput>(
    () => initial ?? { days: [1, 2, 3, 4, 5], startTime: "09:00", endTime: "17:00", timezone: Intl.DateTimeFormat().resolvedOptions().timeZone },
  );
  const [error, setError] = useState("");
  const set = (change: Partial<ScheduleInput>) => setDraft((old) => ({ ...old, ...change }));

  async function submit() {
    const result = parseSchedule(draft);
    if (!result.ok) return setError(result.message);
    setError("");
    await onSubmit(result.value);
  }

  return (
    <div className="card">
      <fieldset className="checks">
        <legend>Days</legend>
        {[1, 2, 3, 4, 5, 6, 7].map((day) => (
          <label className="check" key={day}>
            <input type="checkbox" checked={draft.days.includes(day)}
              onChange={(e) => set({ days: e.target.checked ? [...draft.days, day].sort() : draft.days.filter((d) => d !== day) })} />
            {dayName(day)}
          </label>
        ))}
      </fieldset>
      <div className="filters">
        <label className="field">
          <span>Start time</span>
          <input type="time" value={draft.startTime} onChange={(e) => set({ startTime: e.target.value })} />
        </label>
        <label className="field">
          <span>End time</span>
          <input type="time" disabled={draft.endTime === "24:00"} value={draft.endTime === "24:00" ? "" : draft.endTime}
            onChange={(e) => set({ endTime: e.target.value })} />
        </label>
        <label className="field">
          <span>Time zone</span>
          <input value={draft.timezone} onChange={(e) => set({ timezone: e.target.value.trim() })} />
        </label>
      </div>
      <label className="check">
        <input type="checkbox" checked={draft.endTime === "24:00"} onChange={(e) => set({ endTime: e.target.checked ? "24:00" : "17:00" })} />
        Ends at midnight
      </label>
      <p className="muted">An end time earlier than the start runs into the next day.</p>
      {error && <p className="field-error" role="alert">{error}</p>}
      <div className="row">
        <button type="button" className="button secondary" disabled={pending} onClick={() => void submit()}>{submitLabel}</button>
        {onCancel && <button type="button" className="button tertiary" onClick={onCancel}>Cancel</button>}
      </div>
    </div>
  );
}

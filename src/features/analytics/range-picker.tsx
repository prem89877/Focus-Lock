"use client";

import { Select } from "../../components/ui/states.tsx";
import { earliestDay, PRESETS, presetRange, today, type Preset, type Range } from "../app/insights.ts";

type Props = { value: Range; error: string | null; allowAll?: boolean; onChange: (range: Range) => void };

export function RangePicker({ value, error, allowAll, onChange }: Props) {
  return (
    <>
      <Select
        label="Dates (UTC)"
        value={value.preset}
        options={allowAll ? [["all", "All dates"], ...PRESETS] : PRESETS}
        onChange={(preset) =>
          onChange(
            preset !== "custom" ? presetRange(preset as Preset) : value.from ? { ...value, preset: "custom" } : { ...presetRange("7"), preset: "custom" },
          )
        }
      />
      {value.preset === "custom" &&
        (["from", "to"] as const).map((key) => (
          <label key={key} className="select">
            <span>{key === "from" ? "Start date" : "End date"}</span>
            <input
              type="date"
              className="date"
              value={value[key]}
              min={earliestDay()}
              max={today()}
              aria-invalid={Boolean(error)}
              onChange={(event) => onChange({ ...value, [key]: event.target.value })}
            />
          </label>
        ))}
    </>
  );
}

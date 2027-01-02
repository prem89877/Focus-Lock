import { z } from "zod";

// All days are UTC days: daily_usage_stats is rolled up by UTC date (migration 0022).
// 90 days back from today is what the retention job keeps (migration 0027).
export const MAX_RANGE_DAYS = 90;
const DAY_MS = 86_400_000;

export const dateRangeShape = { from: z.iso.date().optional(), to: z.iso.date().optional() };

type Bounds = { from?: string | undefined; to?: string | undefined };

const dayMs = (date: string) => Date.parse(`${date}T00:00:00.000Z`);
const toDate = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export const isOrdered = (q: Bounds) => !q.from || !q.to || q.from <= q.to;
export const ORDER_ERROR = { path: ["to"], message: "Must not be before from" };

/** Start of the first day and start of the day after the last one, for timestamp filters. */
export const startOfDay = (date: string) => new Date(dayMs(date)).toISOString();
export const endOfDay = (date: string) => new Date(dayMs(date) + DAY_MS).toISOString();

const withinLimit = (q: Bounds, now = Date.now()) => {
  const to = q.to ?? toDate(now);
  return !q.from || (q.from <= to && dayMs(to) - dayMs(q.from) <= MAX_RANGE_DAYS * DAY_MS);
};
export const isWithinLimit = (q: Bounds) => withinLimit(q);
export const LIMIT_ERROR = { path: ["from"], message: `Use a range of at most ${MAX_RANGE_DAYS} days` };

/** Defaults to the last 7 UTC days, ending today. */
export function resolveRange(q: Bounds, now = Date.now()) {
  const to = q.to ?? toDate(now);
  const from = q.from ?? toDate(dayMs(to) - 6 * DAY_MS);
  return { from, to };
}

export function eachDay(from: string, to: string): string[] {
  const days: string[] = [];
  for (let ms = dayMs(from); ms <= dayMs(to); ms += DAY_MS) days.push(toDate(ms));
  return days;
}

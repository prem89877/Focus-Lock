// Application-layer tests with an in-memory Supabase. Aggregation, replay protection, retention and
// RLS live in the database and are covered by supabase/tests (004, 006) on a disposable Postgres.
import assert from "node:assert/strict";
import { test } from "node:test";

import type { Db } from "../src/lib/supabase/types.ts";
import { eachDay, endOfDay, resolveRange } from "../src/lib/validation/date-range.ts";
import { parse, parseBody } from "../src/lib/validation/parse.ts";
import * as activity from "../src/modules/activity/service.ts";
import * as analytics from "../src/modules/analytics/service.ts";

const ME = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const FAMILY = "33333333-3333-4333-8333-333333333333";
const ID = "44444444-4444-4444-8444-444444444444";
const DEVICE = "55555555-5555-4555-8555-555555555555";

type Row = Record<string, unknown>;
type Reply = { data?: unknown; error?: unknown };

function fakeDb(tables: Record<string, Row[]> = {}, rpcs: Record<string, Reply> = {}) {
  const calls: { fn: string; args: Row }[] = [];
  const from = (table: string) => {
    let rows = [...(tables[table] ?? [])];
    let window: [number, number] | undefined;
    const keep = (match: (row: Row) => boolean) => {
      rows = rows.filter(match);
      return query;
    };
    const result = () => (window ? rows.slice(window[0], window[1] + 1) : rows);
    const query = {
      select: () => query,
      order: () => query,
      range: (a: number, b: number) => {
        window = [a, b];
        return query;
      },
      eq: (c: string, v: unknown) => keep((r) => r[c] === v),
      in: (c: string, v: unknown[]) => keep((r) => v.includes(r[c])),
      is: (c: string, v: unknown) => keep((r) => r[c] === v),
      not: (c: string, _op: string, v: unknown) => keep((r) => r[c] !== v),
      gte: (c: string, v: string) => keep((r) => String(r[c]) >= v),
      lte: (c: string, v: string) => keep((r) => String(r[c]) <= v),
      lt: (c: string, v: string) => keep((r) => String(r[c]) < v),
      maybeSingle: async () => ({ data: result()[0] ?? null, error: null }),
      then: (resolve: (value: Reply) => unknown) => Promise.resolve({ data: result(), error: null }).then(resolve),
    };
    return query;
  };
  const rpc = async (fn: string, args: Row = {}) => {
    calls.push({ fn, args });
    return { data: null, error: null, ...rpcs[fn] };
  };
  return { db: { from, rpc } as unknown as Db, calls };
}

const log = (extra: Row = {}): Row => ({
  id: ID, user_id: ME, event_type: "block_attempt", event_code: "blocked", device_id: DEVICE,
  rule_id: null, family_id: null, domain: "video.test.invalid", occurred_at: "2027-01-02T10:00:00.000Z",
  ...extra,
});
const stat = (extra: Row = {}): Row => ({
  user_id: ME, device_id: DEVICE, family_id: null, stat_date: "2027-01-02",
  blocked_attempts: 2, enforcement_events: 1, unlocks: 1, emergency_unlocks: 0, ...extra,
});
const range = { from: "2027-01-01", to: "2027-01-02" };

test("date ranges are UTC, inclusive and default to seven days", () => {
  assert.deepEqual(resolveRange({}, Date.parse("2027-01-02T23:59:00Z")), { from: "2026-12-27", to: "2027-01-02" });
  assert.deepEqual(eachDay("2026-12-31", "2027-01-01"), ["2026-12-31", "2027-01-01"]);
  assert.equal(endOfDay("2027-01-02"), "2027-01-03T00:00:00.000Z");
});

test("filters are validated and account IDs cannot be supplied", () => {
  const bad: Row[] = [
    { userId: OTHER },
    { limit: "101" },
    { category: "payments" },
    { from: "2027-01-02", to: "2027-01-01" },
    { scope: "personal", familyId: FAMILY },
  ];
  for (const query of bad) {
    assert.throws(() => parse(activity.listActivitySchema, query), { code: "VALIDATION_ERROR" });
  }
  assert.throws(() => parse(analytics.statsQuerySchema, { from: "2026-01-01", to: "2027-01-01" }), {
    code: "VALIDATION_ERROR",
  });
});

test("activity is limited to the session user and paginated", async () => {
  const { db } = fakeDb({ activity_logs: [log(), log({ id: OTHER }), log({ user_id: OTHER })] });
  const page = await activity.listActivity(db, ME, parse(activity.listActivitySchema, { limit: "1" }));
  assert.equal(page.items.length, 1);
  assert.equal(page.hasMore, true);
  await assert.rejects(activity.getActivity(db, OTHER, OTHER), { code: "NOT_FOUND" });
});

test("ingest accepts no URLs or timestamps and maps a bad credential", async () => {
  const event = { clientEventId: ID, type: "block_attempt", code: "blocked", ruleId: ID };
  for (const extra of [{ url: "https://x.test/?t=1" }, { occurredAt: "2027-01-01" }, { domain: "x.test/path" }]) {
    assert.throws(() => parse(activity.ingestSchema, { events: [{ ...event, ...extra }] }), {
      code: "VALIDATION_ERROR",
    });
  }
  const { db, calls } = fakeDb({}, { ingest_device_activity: { data: 1 } });
  const input = parse(activity.ingestSchema, { events: [event] });
  assert.deepEqual(await activity.ingestActivity(db, "\\xab", input), { received: 1, stored: 1 });
  assert.equal(calls[0]?.args.p_secret_hash, "\\xab");

  const denied = fakeDb({}, { ingest_device_activity: { error: { code: "42501" } } });
  await assert.rejects(activity.ingestActivity(denied.db, "x", input), { code: "AUTHENTICATION_ERROR" });
});

test("a full batch fits the ingest body limit", async () => {
  const domain = `${"a".repeat(60)}.${"b".repeat(60)}.${"c".repeat(60)}.${"d".repeat(60)}.test`;
  const events = Array.from({ length: 100 }, () => ({
    clientEventId: ID, type: "block_attempt", code: "c".repeat(40), ruleId: ID, domain,
  }));
  const request = new Request("http://localhost/api/device-sync/activity", {
    method: "POST",
    body: JSON.stringify({ events }),
  });
  const parsed = await parseBody(request, activity.ingestSchema, activity.INGEST_MAX_BYTES);
  assert.equal(parsed.events.length, 100);
});

test("summary fills empty days and never includes another user", async () => {
  const { db } = fakeDb({ daily_usage_stats: [stat(), stat({ user_id: OTHER, blocked_attempts: 99 })] });
  const result = await analytics.getSummary(db, ME, parse(analytics.statsQuerySchema, range));
  assert.equal(result.days.length, 2);
  assert.equal(result.days[0]?.blockedAttempts, 0);
  assert.equal(result.totals.blockedAttempts, 2);
  assert.equal(result.totals.approvedUnlocks, 1);
});

test("device summary reads more rows than one chunk without truncation", async () => {
  const rows = Array.from({ length: 2500 }, () => stat({ blocked_attempts: 1 }));
  const { db } = fakeDb({ daily_usage_stats: rows, devices: [{ id: DEVICE, name: "Laptop" }] });
  const result = await analytics.getDeviceSummary(db, ME, parse(analytics.statsQuerySchema, range));
  assert.equal(result.devices[0]?.name, "Laptop");
  assert.equal(result.devices[0]?.blockedAttempts, 2500);
});

test("family totals require owner or admin before the database is asked", async () => {
  const row = { user_id: OTHER, display_name: "B", blocked_attempts: 3, enforcement_events: 0, unlocks: 0, emergency_unlocks: 0 };
  const membership = (role: string) => ({
    family_memberships: [{ family_id: FAMILY, user_id: ME, role, status: "active" }],
  });
  const member = fakeDb(membership("member"), { get_family_usage_summary: { data: [row] } });
  await assert.rejects(analytics.getFamilySummary(member.db, ME, FAMILY, range), { code: "AUTHORIZATION_ERROR" });
  assert.equal(member.calls.length, 0);

  const owner = fakeDb(membership("owner"), { get_family_usage_summary: { data: [row] } });
  const result = await analytics.getFamilySummary(owner.db, ME, FAMILY, range);
  assert.equal(result.totals.blockedAttempts, 3);
});

# Backend Phase 5: activity, analytics, retention, hardening

Note: "Phase 5" of the backend. It is not the same as the database phase 5 (billing, migrations 0024-0029).

## Compatibility with Phases 1-4
Same modular monolith, route wrappers, response format, Zod validation, session check and RLS.
No migration, schema, RLS or SQL change. The database already writes `activity_logs` and
`daily_usage_stats` (0022, 0023); the application only reads them and forwards device events.

## Endpoints
All need a signed-in user unless noted. Errors: 400, 401, 403, 404, 429, 500.

| Method and path | Query or body |
|---|---|
| `GET /api/activity` | `category, deviceId, scope, familyId, from, to, sort, limit (max 100), offset` |
| `GET /api/activity/{activityId}` | own rows only, otherwise 404 |
| `POST /api/device-sync/activity` | device credential (Bearer). `events[1..100]`: `clientEventId, type, code, ruleId, domain?` |
| `GET /api/analytics/summary` | `from, to, deviceId, scope, familyId` (one day: `from` = `to`) |
| `GET /api/analytics/devices` | same |
| `GET /api/analytics/unlocks` | same |
| `GET /api/analytics/sync` | `from, to, deviceId, limit, offset` |
| `GET /api/families/{familyId}/analytics` | owner/admin. `from, to` |

Maintenance: `GET` or `POST /api/internal/maintenance` with `Authorization: Bearer <CRON_SECRET>`.

## Activity logging
Categories: `block_attempt, enforcement, rule_change, unlock, device_registration, device_sync, security`.
Stored: IDs, category, code, server time and, for blocks, a domain listed by the matched rule.
No URLs, query strings, titles, free text, credentials or payment data.
Ingest skips repeated `clientEventId` values and rules not assigned to the device.
Users cannot insert, change or delete rows. Partners get no access. Family managers get totals only.

## Analytics
- Source: `daily_usage_stats`, rolled up once per stored event by a database trigger.
- `blockedAttempts` counts `block_attempt` reports. `enforcementEvents` counts `enforcement` reports,
  the device's claim of successful blocking. Publishing or acknowledging a policy counts as neither.
- Ranges default to 7 days, at most 90 days apart. All days are UTC.
- The event date is the **server receipt time**. Events sent late by an offline device count on the
  day they arrive. No user time zone is stored.
- Unlock statistics group requests by the day requested; the daily summary counts approvals by the
  day approved.
- Personal and family rows are separate, so nothing is counted twice.

## Retention
`/api/internal/maintenance` calls `purge_expired_activity(10000)` (0027) after unlock and
subscription expiry. Each call deletes at most 10,000 rows per table and is safe to repeat.
Counts are written to the server log.

- Activity logs: older than 90 days.
- Daily statistics: **also** purged, before the last 90 UTC days. This is what the existing
  database function does; keeping statistics longer needs an approved migration.
- `private.audit_events`, payments, subscriptions and webhook events are never purged.
- Capacity is 10,000 rows per table per call. Call often enough to stay ahead of new events
  (every minute is suggested for unlock expiry anyway).

## Security review
Added: HSTS, a partial CSP (framing, base URI, objects, form targets), Permissions-Policy,
per-user rate limits on the new read APIs, per-device limit and 64 KiB body limit on ingest.

Open findings (not fixed here):
1. A rule manager can disable, delete or edit a rule and so bypass cooldown or partner approval.
   Needs database enforcement (a new migration, approval required).
2. The rate limiter is per process. Use a shared store or WAF rule in production.
3. Client IP comes from `x-forwarded-for`; trustworthy only behind a proxy that overwrites it.
4. Supabase SSR auth cookies are readable by browser scripts (library default). A `script-src`
   CSP should be added together with the frontend.
5. Missing server configuration (for example `CRON_SECRET`) makes internal routes answer 500.
   They stay closed.

RLS, grants and `search_path` were checked through migration 0029's assertions and the SQL tests
on local PostgreSQL, not on the live Supabase project.

## Not supported by the current schema (approval needed to change)
- Login, failed login, logout, password and profile events: the app has no way to write activity
  or audit rows. Supabase Auth logs cover sign-in events.
- Subscription, payment, webhook, family and membership events are not mirrored into
  `activity_logs` (the 0023 trigger maps rule, unlock, device, accountability and policy events).
- Device connect/disconnect history; only sync results and `last_seen_at` exist.
- Separate website and application block counts, and application usage time.
- Family totals list active members only.

Exact change proposals: `docs/PROPOSED_DB_CHANGES.md`.

## Testing
- `npm test`: application layer with an in-memory database and mocked Razorpay.
- `bash scripts/db-tests.sh`: `supabase/tests/001-007` and parallel-session checks on a throwaway
  PostgreSQL. CI (`.github/workflows/ci.yml`) runs it with typecheck, lint, tests and build.

Scenarios A-F run end to end at database level in `007`; Razorpay signature checks for E use mocks
(phase4 tests). Concurrency checks: replayed ingest, daily emergency limit, duplicate webhook,
device quota and parallel purge. There is **no** HTTP end-to-end test against a real Supabase, Google or Razorpay account.

## Performance (one Android phone, local PostgreSQL; indicative only)
- 100,000 activity inserts with the roll-up trigger: about 70 s (about 0.7 ms per event).
- Newest 51 activity rows of one user: under 1 ms using `activity_logs_user_idx`.
- Purge of 10,000 log rows plus 445 statistics rows: about 0.45 s.
- Not done: API load test and sustained ingest load test.
- Summary reads rows in chunks of 1,000 (limit 20,000); sync statistics use a fixed number of queries.

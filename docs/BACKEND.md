# Backend (Phases 1 to 3)

Next.js App Router + TypeScript + Supabase. The SQL in `supabase/migrations` is authoritative; the app does not change it. Nothing here blocks websites or apps: enforcement belongs to future extensions and native clients.

## Setup

1. Node.js 22.18 or newer, then `npm ci`.
2. Copy `.env.example` to `.env.local` and set the variables below.
3. `npm run dev`, then open `GET /api/health`.

| Variable | Notes |
| --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | Project URL |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Anon/publishable key |
| `APP_URL` | Origin of this app, for example `http://localhost:3000`. Used for auth redirects |
| `SUPABASE_SERVICE_ROLE_KEY` | Server only. Used only for device credentials |

## Checks

`npm run typecheck`, `npm run lint`, `npm test`, `npm run build`.

Turbopack has no native bindings on Android/Termux. There, use `npm run build -- --webpack` (and `npm run dev -- --webpack`).

`tests/` uses an in-memory Supabase stand-in. RLS, quota triggers and row locking are database behaviour, covered by `supabase/tests` on a throwaway local Postgres, never on production.

## Layout

| Path | Purpose |
| --- | --- |
| `src/config/env.ts` | Environment validation |
| `src/lib/supabase` | Browser, server, proxy (session refresh) and privileged admin clients |
| `src/lib/api`, `errors`, `validation` | Route wrapper, response format, error mapping, Zod helpers |
| `src/lib/security` | Verified user, redirects, tokens, rate limit |
| `src/modules/{auth,profile,families,devices,quota}` | Business rules |
| `src/app/api` | Route handlers |

## Database types

`scripts/gen-db-types.mjs` reads a local throwaway Postgres built from `supabase/tests/local/000_supabase_stub.sql` and the migrations. Set `PGHOST`, `PGPORT`, `PGUSER` and `PGDATABASE`, then run `node scripts/gen-db-types.mjs`. The types are not generated from the live Supabase project, and RPC result nullability is not recorded.

## API responses

- Success: `{ "success": true, "data": ..., "message": "..." }`
- Error: `{ "success": false, "error": { "code": "...", "message": "...", "fields": [] } }` (`fields` only for validation errors)

Statuses: 400 invalid input, 401 unauthenticated, 403 not allowed (including cross-origin writes), 404 not found or hidden, 409 conflict or quota, 429 rate limited, 500 unexpected. Every endpoint can return 400, 429 (where limited) and 500; protected ones also 401.

## Authentication

Supabase Auth with cookie sessions. Identity always comes from `getUser()`; client-sent IDs never establish it. Passwords are handled only by Supabase.

- Registration and reset answers do not reveal whether an address exists.
- Logout ends the current session.
- Recovery: request, open the emailed link, `/api/auth/callback` exchanges the code and redirects to `/reset-password`, then `POST /api/auth/password` within 15 minutes. Other sessions are then ended. The `/reset-password` page is frontend work and does not exist yet.
- Phone OTP is not implemented.

Manual configuration still required (not done or tested by this code):

- Supabase: Site URL and redirect allow list containing `<APP_URL>/api/auth/callback`, email confirmation setting, production SMTP.
- Google: OAuth client in Google Cloud with the Supabase callback URL, then enable the Google provider in Supabase.

## Profiles

The signup trigger creates the profile; `ensure_my_profile()` is the only repair path. Only `displayName` and `timezone` can be changed.

## Families

Roles are `owner`, `admin`, `member`. Creating a family creates the owner membership atomically. Inviting requires an active Family plan. Invitations create `member` only, last 7 days, and the raw token is returned once (only its hash is stored). **No invitation email is sent**: the caller delivers the token. Acceptance is checked and locked in the database (expiry, replay, invited verified email, 6 active members including the owner). Pending invitations do not count toward the limit. Joining never changes a personal subscription.

The owner cannot be removed. Only the owner changes roles or removes an admin.

## Devices

Registration always creates a personal device. To make it family managed, its user offers it to a family: owner/admin is assigned at once, a member waits for approval. Revocation is soft and permanent.

Limits: Free 2 and Premium 5 personal devices; Family 15 family devices. Database triggers lock the scope row and count, so concurrent requests cannot exceed them. Downgrade or expiry keeps everything and only blocks additions (`GET /api/quota`).

Credentials: 32 random bytes, only the SHA-256 hash is stored, 90 day expiry. Personal device: its user manages credentials. Family device: owner/admin. Rotation keeps the old secret valid for 5 minutes; `DELETE` revokes all immediately. The device client protocol is Phase 3 work.

## Endpoints

"User" means a signed-in user. Bodies are JSON; unknown fields are rejected.

| Method and path | Access | Input | Data / errors |
| --- | --- | --- | --- |
| `POST /api/auth/register` | public | `email, password, confirmPassword` | null / 403 signup disabled |
| `POST /api/auth/login` | public | `email, password` | `userId` / 401, 403 unverified |
| `POST /api/auth/logout` | public | none | null |
| `POST /api/auth/password-reset` | public | `email` | null |
| `POST /api/auth/password` | recovery session | `password, confirmPassword` | null / 403 |
| `GET /api/auth/google?next=` | public | same-origin path | redirect |
| `GET /api/auth/callback` | public | `code, next` | redirect; failures go to `/?auth_error=` |
| `GET, PATCH /api/profile` | own profile | `displayName?, timezone?` | profile |
| `GET /api/families` | user | none | own families |
| `POST /api/families` | user | `name` | 201 `familyId` |
| `GET /api/families/:familyId` | member | none | family / 404 |
| `GET .../members` | member | none | `userId, displayName, role, joinedAt` |
| `PATCH .../members/:userId` | owner | `role` (`admin`, `member`) | null / 403, 404 |
| `DELETE .../members/:userId` | owner, admin | none | null / 403 |
| `GET .../invitations` | owner, admin | none | up to 50 pending |
| `POST .../invitations` | owner, admin | `email` | 201 `invitationId, token` / 409 |
| `DELETE .../invitations/:invitationId` | owner, admin | none | null / 404, 409 |
| `POST /api/family-invitations/:token/accept` | invited user | none | `familyId` / 400, 409 |
| `GET /api/devices` | user | `scope, familyId, platform, status, limit, offset` | `items, limit, offset, hasMore` |
| `POST /api/devices` | user | `platform, name, appVersion?` | 201 `deviceId` / 409 quota |
| `GET /api/devices/:deviceId` | its user, family manager | none | device / 404 |
| `PATCH /api/devices/:deviceId` | its user, family manager | `name` | device / 403, 409 |
| `DELETE /api/devices/:deviceId` | personal: its user; family: manager | none | null / 403 |
| `POST .../family-assignment` | device's user, family member | `familyId` | `status` (`assigned`, `pending`) / 409 quota |
| `DELETE .../family-assignment` | manager, or requester cancelling | none | null / 409 |
| `POST .../family-assignment/decision` | manager | `approve` | null / 409 |
| `POST .../credentials` | same as revoke | none | 201 `credentialId, secret` / 409 |
| `DELETE .../credentials` | same as revoke | none | `revoked` count |
| `GET /api/quota?familyId=` | own, or family member | optional `familyId` | per resource usage |
| `GET /api/health` | public | none | liveness |

## Rate limiting

A fixed-window limiter in process memory. It is per instance and resets on restart, so it is **not** reliable across multiple Vercel instances. Production needs a shared store or a WAF rule. Supabase Auth also applies its own limits.

## Not supported by the current schema

- Declining an invitation (a manager can revoke it; it also expires).
- Leaving a family on your own (an owner or admin removes the member).
- A database rule against duplicate pending invitations (the app check can race).
- Device `platformVersion` or other metadata, and user updates to `appVersion`.
- Detecting the same physical device registered twice.
- Registering straight into family scope: a user at their personal limit cannot add a new family device.

Family ownership transfer and archiving exist in the database but have no endpoint, as Phase 2 did not ask for them.

## Phase 3: categories, rules, policies, device sync

All writes use the database functions of migrations 0013, 0016, 0017 and 0026. No SQL changed.
Every request below needs a signed-in user unless it says "device" or "worker". Responses use the
shared shape. Lists take `limit` (1-100, default 50) and `offset` and return `items` and `hasMore`.
Errors: 400 validation, 401, 403, 404 (also for rows hidden by RLS), 409 conflict or quota, 429, 500.

### Endpoints
| Method and path | Who | Input |
|---|---|---|
| GET `/api/blocking-categories`, `/{id}` | user | active categories only, read only |
| GET `/api/blocking-categories/{id}/entries` | user | `type=domain\|app` |
| GET `/api/blocking-rules` | user | `scope`, `familyId`, `enabled` |
| POST `/api/blocking-rules` | owner; family owner/admin | `{name, familyId?}` |
| GET `/api/blocking-rules/{id}` | viewer | |
| PATCH, DELETE `/api/blocking-rules/{id}` | manager | `{name?, enabled?}` |
| GET, POST `.../targets` | viewer, manager | see target formats |
| DELETE `.../targets/{targetId}` | manager | no update: remove and add |
| GET, POST `.../schedules` | viewer, manager | `{days, startTime, endTime, timezone}` |
| PATCH, DELETE `.../schedules/{scheduleId}` | manager | PATCH replaces all four fields |
| GET, POST `.../devices` | viewer, manager | `{deviceId}` |
| DELETE `.../devices/{deviceId}` | manager | |
| GET `/api/device-sync/policy` | device | `knownVersion?`, `knownChecksum?` |
| POST `/api/device-sync/acknowledge` | device | `{sequence, version, checksum, outcome, errorCode?}` |
| POST `/api/device-sync/status` | device | no body; heartbeat and server state |
| GET, POST `/api/internal/policy-worker` | worker | `reconcile=true` optional |

Manager = owner of a personal rule, or owner/admin of the rule's family. Viewer = manager or the
user of an assigned device. Scope is fixed at creation.

### Rule lifecycle and quotas
Create, add targets, add schedules, assign devices; each step is its own transaction. A rule with no
target blocks nothing, and a rule with no schedule applies at all times. `enabled` switches it off and
on. DELETE removes the row (audit event kept). The 0026 trigger locks the scope and counts **all
existing rules, enabled or not**: Free 10, Premium and Family unlimited; family rules need an active
Family plan. After a downgrade nothing is removed and only new creation is refused.

### Target formats
- `{type:"domain", domain}`: exact host name; lower-cased, one trailing dot removed. Use punycode.
- `{type:"category", categoryId}`: active categories.
- `{type:"app", platform:"android"|"macos"|"windows", appIdentifier}`.
- `{type:"ios_selection", selectionRef, deviceId}`: opaque reference kept by the iOS app.

### Schedules
ISO days (1 = Monday) of the start day; `HH:MM`, end may be `24:00`, end before start is overnight.
`timezone` is `UTC` or an IANA name, stored per schedule; DST behaviour is in POLICY_SYNC.md.
Overlapping schedules and rules combine as a union (all rules block, so there is no priority).

### Policy document and worker
The database queues jobs by trigger. The worker claims them (lease 120 s, SKIP LOCKED), compiles and
publishes. Document: see POLICY_SYNC.md, plus `unlocks[] {rule_id, request_id, expires_at}` (the
client must end an unlock at `expires_at`). Arrays are sorted and de-duplicated; an unchanged
document creates no new version. Retries use exponential backoff, 8 attempts, then `failed`
(`retry_failed_policy_job`). `reconcile=true` queues devices that never had a policy.
A run claims up to 50 jobs within about 20 s.

**Setup needed:** set `CRON_SECRET` (32+ random characters) and `SUPABASE_SERVICE_ROLE_KEY`, then
configure a scheduler (for example Vercel Cron) to call the worker with
`Authorization: Bearer <CRON_SECRET>`. No scheduler is configured in this repository, so until one
is, no policy is generated.

### Device sync
`Authorization: Bearer <secret>` from the credential endpoint of Phase 2. Policy status is
`not_ready` (keep the last policy), `up_to_date` or `update` (`documentText`; verify SHA-256).
Only full documents are delivered. `last_delivered_at` records a fetch, including `up_to_date`.
Only `applied` or `failed` reports change applied state. `sequence` must increase; after a reinstall
continue from `lastReportSequence`. The backend cannot guarantee offline enforcement.

### Rate limits (in memory, per instance)
Rule writes 60/min per user. Device: 600/min per IP; per credential policy 60, acknowledge 30,
status 30. Worker 30/min per IP.

### Limits of the current schema
- No function creates a rule with its targets, schedules and devices in one transaction.
- No rule description or type, no target update function, no per-rule target limit (a document over
  1 MiB fails its job).
- Reports cannot store client version, client time or a separate "received" state.
- Subdomain matching is not defined by the schema: decide it before building clients.
- The database does not stop disabling, editing or deleting a rule that has a timed lock or
  accountability mode. Decide this with the Phase 4 unlock API.

## Phase 4: partners, unlocks, subscriptions, Razorpay

See `PHASE4_API.md`.

## Phase 5: activity, analytics, retention

Endpoints, calculation rules, retention, security findings and limits: `docs/PHASE5_BACKEND.md`.
Deployment checklist and troubleshooting: `docs/DEPLOYMENT.md`.

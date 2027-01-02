# Backend (Phases 1 and 2)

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

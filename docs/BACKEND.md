# Backend foundation (Phase 1)

Next.js App Router + TypeScript + Supabase. The SQL in `supabase/migrations` is authoritative; the app does not change it. Nothing here blocks websites or apps: enforcement belongs to future extensions and native clients.

## Setup

1. Node.js 22.18 or newer, then `npm ci`.
2. Copy `.env.example` to `.env.local` and fill in the project URL and anon/publishable key.
3. `npm run dev`, then open `GET /api/health`.

## Checks

`npm run typecheck`, `npm run lint`, `npm test`, `npm run build`.

Turbopack has no native bindings on Android/Termux. There, use `npm run build -- --webpack` (and `npm run dev -- --webpack`).

## Layout

| Path | Purpose |
| --- | --- |
| `src/config/env.ts` | Environment validation; rejects service-role/secret keys in the public variable |
| `src/lib/supabase/client.ts` | Browser client (anon key, RLS) |
| `src/lib/supabase/server.ts` | Per-request server client (user session, RLS) |
| `src/lib/supabase/proxy.ts`, `src/proxy.ts` | Session cookie refresh; authorizes nothing |
| `src/lib/errors`, `src/lib/api`, `src/lib/validation` | Errors, JSON response format, Zod helpers |
| `src/lib/security` | Verified user, ownership check, safe redirects |
| `src/types/database.types.ts` | Generated database types |

Future feature modules go in `src/modules/<name>` when they are implemented.

There is no service-role client: nothing in Phase 1 needs to bypass RLS.

## API responses

- Success: `{ "success": true, "data": ..., "message": "..." }`
- Error: `{ "success": false, "error": { "code": "...", "message": "...", "fields": [] } }` (`fields` only for validation errors)

## Database types

`scripts/gen-db-types.mjs` reads a local throwaway Postgres built from `supabase/tests/local/000_supabase_stub.sql` and the migrations. Set `PGHOST`, `PGPORT`, `PGUSER` and `PGDATABASE`, then run `node scripts/gen-db-types.mjs`. The types are not generated from the live Supabase project, and RPC result nullability is not recorded.

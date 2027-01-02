# Frontend, Phase 1

## Layout
- `src/app/(auth)`: login, signup, forgot-password, reset-password. `src/app/dashboard`: protected shell.
- `src/features/auth`, `src/components/ui`, `src/hooks`, `src/services` (API client), `src/config/routes.ts`.

## Auth and protection
- The browser calls only the existing `/api/auth/*` routes. Sessions stay in Supabase SSR cookies.
- `src/proxy.ts` redirects signed-out visitors from `/dashboard`. The dashboard layout verifies the user on the server.
- The API is same-origin only, so there is no separate backend base URL.

## External configuration
- Supabase: enable the Email and Google providers; add `<APP_URL>/api/auth/callback` to the redirect URLs.
- Google Cloud: OAuth client that uses the Supabase callback URL.
- Environment: see `.env.example`.

## Known gaps
- Signup has no full-name field: the register API does not accept one.
- No component or browser tests (no DOM test framework installed).
- Supabase flows are not tested against a real project.

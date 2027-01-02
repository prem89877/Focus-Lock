# Frontend

## Layout
- `src/app/(auth)`: login, signup, forgot-password, reset-password.
- `src/app/dashboard`: protected app. Overview, devices, rules, categories, family, accountability, unlock requests, and `[section]` placeholders.
- `src/components/app`: sidebar, mobile drawer, top bar, breadcrumbs. `src/components/ui`: shared fields, states, dialog, theme toggle.
- `src/features`: auth, dashboard, devices, categories, rules, family, accountability, unlocks, and `app/` (pure status and permission logic, invitation forms).
- `src/services`: `api-client.ts`, `auth.ts`, `focus.ts`, `family.ts` (typed calls to existing routes). `src/hooks`: loading and single-flight writes.

## Auth and protection
- The browser calls only the existing `/api/*` routes. Sessions stay in Supabase SSR cookies.
- `src/proxy.ts` redirects signed-out visitors from `/dashboard`. The dashboard layout verifies the user on the server.
- The API is same-origin only, so there is no separate backend base URL.
- Hiding a control is not authorization. The backend checks every write.

## Policy status
- "Applied" needs a device report for the current target version. Saving a rule never counts.
- The API has no version-stamped delivery or separate acknowledgement, so the Delivered and Acknowledged
  steps on rules and devices are marked done only once Applied is confirmed.
- Sync state exists only for the caller's own devices. Other family devices show "Enforcement unknown".

## Family, partners and unlocks
- Invitation codes are shown once. The inviter sends the code; the invitee pastes it after signing in.
- The countdown is visual and uses the device clock. Activation is offered only when the server returns `canComplete`.
- Approvals are split by request type: pending emergency requests belong to family owners and admins, pending
  standard requests to the chosen partner.
- Emergency eligibility is decided by the server at request time.

## External configuration
- Supabase: enable the Email and Google providers; add `<APP_URL>/api/auth/callback` to the redirect URLs.
- Google Cloud: OAuth client that uses the Supabase callback URL.
- Environment: see `.env.example`.

## Missing backend capabilities
- No server search or sort for devices and rules: the client loads all pages (up to 2000 items).
- No device-to-rules endpoint: rule counts and assigned rules need three requests per rule.
- Rules have no description, type or schedule enabled/disabled field. Removing all time windows makes a rule always on.
- No transactional rule creation with children: a partial failure is reported and the rule is kept.
- No offline flag; "Sync overdue" is the nearest state.
- No notifications API: top-bar alerts are derived from device sync state.
- Categories have no entry counts or applicable-target field.
- Quota `personal_rules` counts all rules, including inactive ones.
- No list of received invitations, no decline, and no invitation email.
- No leave family, ownership transfer or archive routes.
- No emergency eligibility or next-availability endpoint.
- The approvals list has no approval type, device details or past decisions.
- No separate device acknowledgement stage for unlocks.
- Unlock history filters by stored status and has no server sort.

## Known gaps
- Signup has no full-name field: the register API does not accept one.
- Tests cover logic and API calls with a mocked `fetch`. There are no component, browser, theme-rendering or
  responsive tests (no DOM test framework installed).
- Flows are not tested against a real Supabase project.

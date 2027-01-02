# Frontend

## Layout
- `src/app/(auth)`: login, signup, forgot-password, reset-password.
- `src/app/dashboard`: protected app. Overview, devices, rules, categories, family, accountability, unlock requests,
  subscriptions, payments, settings, and `[section]` placeholders.
- `src/components/app`: sidebar, mobile drawer, top bar, breadcrumbs. `src/components/ui`: shared fields, states, dialog, theme toggle.
- `src/features`: auth, dashboard, devices, categories, rules, family, accountability, unlocks, subscriptions, settings,
  and `app/` (pure status, permission and checkout logic, invitation forms).
- `src/services`: `api-client.ts`, `auth.ts`, `focus.ts`, `family.ts`, `billing.ts` (typed calls to existing routes).
  `src/hooks`: loading and single-flight writes.

## Activity and analytics (Phase 5)
- `/dashboard/activity`: filters for category, device, scope, family, UTC dates and order; server pagination; inline details.
- `/dashboard/analytics`: daily statistics with day, week or month grouping (summed in the browser from daily rows),
  per-device totals, unlock and sync reports, and per-member family totals for owners and admins.
- `src/services/insights.ts`, `src/features/app/insights.ts`, `src/features/activity`, `src/features/analytics`.
- Charts are plain HTML and CSS with a table alternative. No charting library.
- The server deletes activity logs and daily statistics after 90 days. The browser deletes nothing.

Not supported by the backend, so not built: activity search and status filter, export, category or rule analytics,
separate website and application counts, and a separate acknowledgement stage.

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

## Subscriptions and payments
- Individual and family subscriptions are shown separately. Owners and admins can read family billing; only the owner
  can buy or cancel.
- Limits and prices come from `/api/subscription-plans`. Without server price configuration, plans cannot be bought.
- Payments are one-time Razorpay orders for a period. There is no automatic renewal.
- Razorpay Checkout is loaded from `checkout.razorpay.com`. Success is shown only after the server verifies it.
- The browser keeps only order references and idempotency keys in `localStorage`.

## Settings
- Profile: display name and time zone. Email is read-only.
- Password changes use the emailed recovery link, because the API accepts a new password only in a recovery session.

## External configuration
- Supabase: enable the Email and Google providers; add `<APP_URL>/api/auth/callback` to the redirect URLs.
- Google Cloud: OAuth client that uses the Supabase callback URL.
- Razorpay: keys, webhook secret, period and prices. Use test-mode keys outside production.
- Environment: see `.env.example`.

## Missing backend capabilities
- No server search or sort for devices and rules: the client loads all pages (up to 2000 items).
- No device-to-rules endpoint: rule counts and assigned rules need three requests per rule.
- Rules have no description, type or schedule enabled/disabled field. Removing all time windows makes a rule always on.
- No transactional rule creation with children: a partial failure is reported and the rule is kept.
- No offline flag; "Sync overdue" is the nearest state.
- No notifications API or notification preferences: top-bar alerts are derived from device sync state.
- Categories have no entry counts or applicable-target field.
- Quota `personal_rules` counts all rules, including inactive ones.
- No list of received invitations, no decline, and no invitation email.
- No leave family, ownership transfer or archive routes.
- No emergency eligibility or next-availability endpoint.
- The approvals list has no approval type, device details or past decisions.
- No separate device acknowledgement stage for unlocks.
- Unlock history filters by stored status and has no server sort.
- No payment list, receipt or refund-detail routes. The payments page covers orders started in this browser and
  lookup by order reference.
- No resume-cancellation route, scheduled downgrade or plan-change proration.
- No account deletion route (the database functions exist), email change, or "sign out other sessions" route.

## Known gaps
- Signup has no full-name field: the register API does not accept one.
- Tests cover logic and API calls with a mocked `fetch`. There are no component, browser, theme-rendering or
  responsive tests (no DOM test framework installed).
- No real or test-mode Razorpay transaction has been run.
- Flows are not tested against a real Supabase project.

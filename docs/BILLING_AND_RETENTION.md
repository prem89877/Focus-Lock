# Billing, quotas, retention and account deletion (Phase 5)

## Plans
| Code | Scope | Devices | Rules | Members |
|---|---|---|---|---|
| free_individual (default) | user | 2 | 10 | - |
| premium_individual | user | 5 | unlimited | - |
| family | family | 15 | unlimited | 6 including owner |

Prices and billing intervals are not approved, so none are stored. The server sets the order
amount and the paid-period end.

## Entitlement
A subscription entitles while `current_period_end > now()` (status active, past_due or cancelled).
No scheduled job is needed for this. Without a running paid period a user has the Free plan.
A family without a running Family plan keeps everything it has but cannot add members,
invitations, family rules or family devices. Creating the family and its owner needs no plan.
Personal and family entitlements are never merged.

| Event | Result |
|---|---|
| Failed renewal | past_due; the paid period stays; no extra grace period |
| Cancel | cancelled; access until period end |
| Period end | expired (free limits, or read-only family) |
| Full refund | that payment's period is removed |
| Family archived / account deleted | subscription cancelled or anonymised; records kept |

## Over-quota state
`get_quota_status(family_id or null)` returns `used`, `max_allowed`, `over_quota`, `can_add`.
Over quota blocks additions only (SQLSTATE `FL001`). Nothing is deleted, disabled or detached,
and existing rules stay editable and enforced. The user or owner/admin gets back under the limit
by deleting rules, revoking or unassigning devices, or removing members.

A device that is unassigned or detached from a family returns to personal scope even if that
puts the user over quota. A member needs a free personal slot to register a device before
requesting family assignment.

## Payment flow (server responsibilities)
1. Create the Razorpay order, then call `record_payment_order`. Check the price on the server.
2. Checkout return: **verify the signature in Next.js**, then call `record_verified_payment`.
3. Webhook: verify the signature over the raw body, then call `process_payment_webhook` with the
   event ID, SHA-256 of the body and the mapped status (`captured`, `failed`, `refunded`, or null).
   Send `refunded` only for a full refund.
4. Results: applied, ignored, duplicate, rejected, unknown_order, amount_mismatch. The last two
   are stored as `failed` and can be retried with the same event ID; monitor them.

SQL does not verify signatures. Never pass card, UPI or bank data, or Razorpay secrets.
If the call raises an error, nothing is stored; return a non-2xx response so Razorpay retries.

## Retention
`purge_expired_activity(batch)` deletes `activity_logs` older than 90 days and
`daily_usage_stats` older than the last 90 UTC days, at most `batch` rows per table per call.

- With `pg_cron` enabled **before** migration 0027: hourly jobs are created by the migration.
- Enabled later: run as postgres
  `select cron.schedule('focuslock-purge-activity','17 * * * *','select public.purge_expired_activity(50000)');`
- Without `pg_cron`: a server cron calls the function with the service role at least daily,
  repeating while either returned count equals the batch size.

Also schedule `expire_subscriptions()` (status labels only) and `advance_unlock_requests()`.

Audit events, payment records, subscriptions and webhook events are **not** deleted. Their
retention period must be set with legal and accounting advice before launch.

## Account deletion
1. Call `account_deletion_blockers(user_id)`. Owners must transfer or archive listed families.
2. Call the Supabase Auth admin `deleteUser`. The database cascades in one transaction.

Removed: profile, memberships, devices, credentials, policies, sync states, jobs, personal rules,
unlock requests and decisions, accountability links, activity logs, statistics. E-mail references
in other users' invitations are cleared. Kept without the profile link: subscriptions, payment
records (provider IDs, amounts). Audit events keep the bare user UUID.
Backups and Razorpay's own records are outside this workflow.

## Retention through the application
`/api/internal/maintenance` now also calls `purge_expired_activity(10000)`. It needs `CRON_SECRET`
and a scheduler (see `docs/DEPLOYMENT.md`). It can run alongside the `pg_cron` job.

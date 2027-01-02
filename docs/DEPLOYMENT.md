# Deployment readiness

Status: code is tested locally. **Nothing has been deployed or configured externally by this work.**
Do not call the backend production ready until every box is ticked.

## Environment variables (server, per environment)
| Variable | Secret | Needed for |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` | no | everything |
| `APP_URL` | no | auth redirects |
| `SUPABASE_SERVICE_ROLE_KEY` | yes | devices, ingest, workers, payments |
| `CRON_SECRET` (32+ random characters) | yes | policy worker, maintenance and retention |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` | yes | payments |
| `RAZORPAY_CURRENCY`, `SUBSCRIPTION_PERIOD_DAYS`, `PLAN_PRICE_*_MINOR` | no | selling plans |

## Checklist
### Supabase
- [ ] Migrations 0001-0029 applied in order and verified (see `README.md`)
- [ ] `private` is not an exposed API schema
- [ ] Email provider and confirmations enabled; password policy reviewed
- [ ] Site URL and redirect URL `<APP_URL>/api/auth/callback` allowed
- [ ] Backups / point-in-time recovery chosen

### Google OAuth
- [ ] OAuth client created; authorized redirect URI is the Supabase `/auth/v1/callback` URL
- [ ] Client ID and secret entered in Supabase Auth; consent screen published

### Razorpay
- [ ] Test keys in development and preview; live keys only in production
- [ ] Automatic capture on
- [ ] Webhook `<APP_URL>/api/webhooks/razorpay` with `payment.captured`, `order.paid`,
      `payment.failed`, `refund.processed`, and a separate secret per environment
- [ ] Prices and billing period approved; one full test-mode payment verified

### Hosting (Vercel or similar)
- [ ] Variables set; build `npm run build` (on Android/Termux add `-- --webpack`)
- [ ] Shared or edge rate limiting (the built-in limiter is per instance)
- [ ] Error monitoring and alerts on 5xx, `Database error:` and `Policy job failed:` log lines

### Scheduled jobs (not configured)
- [ ] `/api/internal/policy-worker` every minute, Bearer `CRON_SECRET`
- [ ] `/api/internal/maintenance` every minute, Bearer `CRON_SECRET` (unlock expiry,
      subscription expiry, 90-day purge)

Vercel Cron sends `GET` with that header when `CRON_SECRET` is set. Per-minute schedules need a
plan that allows them; otherwise use an external scheduler. No `vercel.json` is committed, so no
job is activated by deploying. If `pg_cron` already runs the purge (migration 0027), running both
is harmless.

## Rollback
- Backend Phase 5 has no schema change: redeploy the previous build or revert its commit.
- Deleted activity rows cannot be restored except from a database backup.
- HSTS is remembered by browsers for one year; keep HTTPS on the domain.

## Troubleshooting
| Symptom | Check |
|---|---|
| Internal route returns 500 | `CRON_SECRET` or `SUPABASE_SERVICE_ROLE_KEY` missing |
| Internal route returns 401 | wrong Bearer value |
| Activity older than 90 days remains | maintenance not scheduled, or backlog above 10,000 per call |
| Ingest `stored` lower than `received` | repeated `clientEventId`, or rule not assigned to the device |
| Analytics 400 "Too much data" | filter by device or shorten the range |
| Policies never arrive | policy worker not scheduled; `get_policy_job_health()` |

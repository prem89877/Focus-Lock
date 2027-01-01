# FocusLock database: Phases 1-5

Phase 1: identity, family, platforms, devices, base audit.
Phase 2: blocking categories, rules, targets, device assignments, schedules.
Phase 3: immutable policy versions, device sync state, transactional policy-job outbox.
Phase 4: accountability partners, unlock workflows, activity logs, daily statistics, audit coverage.
Phase 5: plans, subscriptions, payments, webhooks, quotas, retention, account deletion, hardening.

**Status: no SQL has been run on Supabase.** Tests pass on a disposable local PostgreSQL
with the local auth stub. They have not been run on Supabase.

## Apply (only after review and approval)
1. Use a fresh Supabase project or branch first.
2. SQL Editor (role postgres): run `supabase/migrations/` files one by one in number order.
   psql in the same order also works.
3. Settings > API: exposed schemas must NOT include `private`.
4. Auth: enable Email and Google providers.
5. Run `supabase/tests/001_phase1_tests.sql` and `002_phase2_tests.sql`,
   `003_phase3_tests.sql`, `004_phase4_tests.sql`, `005_phase5_tests.sql` with psql on a disposable database. `supabase/tests/local/` is for plain local Postgres only, never for Supabase.

If a file fails, its transaction rolls back; fix with review before continuing.

## After Phase 3
Policies are only published once a trusted worker runs (not part of this repository yet).
Migration 0018 queues builds for existing devices. See `docs/POLICY_SYNC.md`.

## After Phase 4
Schedule `advance_unlock_requests()`. The 90-day cleanup arrives with Phase 5. See `docs/UNLOCK_AND_ACTIVITY.md`.

## After Phase 5
Migration 0027 installs the 90-day cleanup function. It is scheduled automatically only if
`pg_cron` was already enabled; otherwise schedule it yourself. See `docs/BILLING_AND_RETENTION.md`.

See `docs/` for manifest, ERD, schema reference, policy sync, billing and security decisions.

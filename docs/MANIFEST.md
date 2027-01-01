# Migration manifest (run in this order)

| File | Purpose | Depends on |
|---|---|---|
| 0001_private_schema_and_baseline_grants.sql | private schema, default privileges | Supabase |
| 0002_audit_events.sql | append-only audit | 0001 |
| 0003_profiles_and_provisioning.sql | profiles, auth triggers | 0002 |
| 0004_families.sql | families, memberships, invitations, helpers | 0003 |
| 0005_platforms_devices_credentials.sql | platforms (seed), devices, credentials | 0004 |
| 0006_rls_policies_and_grants.sql | grants and RLS | 0003-0005 |
| 0007_family_functions.sql | family write functions | 0006 |
| 0008_device_functions.sql | device and credential functions | 0007 |
| 0009_blocking_categories.sql | category catalog, entries, identifier validators | 0005, 0006 |
| 0010_blocking_rules_targets.sql | rules, targets, change-capture hook | 0009 |
| 0011_rule_device_assignments_schedules.sql | assignments, schedules, scope-change pruning | 0010 |
| 0012_rule_rls_policies_and_grants.sql | rule grants and RLS | 0011 |
| 0013_rule_functions.sql | rule write functions | 0007, 0012 |
| 0014_policies_and_sync_states.sql | policy versions, device sync state, immutability, RLS | 0006, 0012 |
| 0015_policy_generation_outbox.sql | outbox, change-capture replacement, device triggers | 0011, 0014 |
| 0016_policy_worker_functions.sql | claim, build input, publish, retry, health | 0015 |
| 0017_device_sync_functions.sql | policy fetch, status report, recovery, staleness | 0008, 0014 |
| 0018_policy_reconciliation.sql | initial builds for existing devices | 0015 |
| 0019_accountability_partners.sql | partnerships, consent, RLS | 0003, 0007 |
| 0020_unlock_requests_decisions.sql | unlock policy columns, state machine, decision history | 0010, 0015 |
| 0021_unlock_functions.sql | unlock functions, auto-ending, unlocks in build input | 0013, 0016, 0019, 0020 |
| 0022_activity_and_usage.sql | activity logs, daily stats, ingestion, family aggregates | 0010, 0017 |
| 0023_audit_coverage.sql | audit indexes and events, activity mirroring | 0002, 0020, 0022 |
| 0024_plans_and_subscriptions.sql | plans (seed), subscriptions, effective plan, RLS | 0003, 0004 |
| 0025_payments_and_webhooks.sql | payments, webhook events, billing functions | 0002, 0024 |
| 0026_quota_enforcement.sql | quota triggers, quota status | 0005, 0010, 0024 |
| 0027_retention.sql | 90-day purge, optional pg_cron | 0022, 0025 |
| 0028_account_deletion.sql | deletion blockers and preparation | 0019, 0024 |
| 0029_final_hardening.sql | revoke PUBLIC/anon execute, security assertions | all |

Later changes continue at 0030. Never edit an applied migration.

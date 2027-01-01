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

Phase 3 continues at 0014. Never edit an applied migration.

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

Phase 2 continues at 0009. Never edit an applied migration.

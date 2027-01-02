# Proposed database changes (awaiting approval)

Nothing here is implemented. No migration file exists and no SQL was run on Supabase.
Each item would be its own forward-only migration (0030 onwards) with tests.

| # | Problem | Proposed change | Decision needed |
|---|---|---|---|
| 1 | A rule manager can bypass cooldown or partner approval by disabling, deleting, unassigning or weakening the rule | Database guard that refuses these actions while the rule uses `cooldown` or `accountability` mode, unless an approved unlock or partner/manager approval covers it | How may a user legitimately remove such a rule (after a cooldown, or with partner approval)? Does it apply to family managers? |
| 2 | `billing.*`, `family.*` and `account.*` audit events do not reach `activity_logs` | Extend `private.mirror_audit_to_activity()`; add `billing` and `family` to `activity_logs_type_chk` (then to the API `category` list) | Who sees family events: only the actor, or also the affected member? |
| 3 | Login, failed login, logout, password and profile events are not recorded | A `service_role`-only function that writes a fixed list of account event codes, called by the auth routes | Failed logins have no verified user. Recommendation: leave them to Supabase Auth logs |
| 4 | Daily statistics are deleted after 90 days together with activity logs | Replace `purge_expired_activity()` with a separate, configurable window for `daily_usage_stats` | How long should statistics be kept? |

Recommended order: 1, 2, 4, 3.

# Schema reference (Phases 1-5)

Column types, constraints and indexes are defined in the migrations; this is the map.

| Table | Holds | Client read | Client write |
|---|---|---|---|
| public.profiles | identity mirror (email nullable) | self | display_name, timezone |
| public.families | family, active/archived | active members | name (owner/admin) |
| public.family_memberships | role, status, history | self; owner/admin see family | functions only |
| public.family_invitations | token hash, expiry, state | owner/admin, hash excluded | functions only |
| public.platforms | platform lookup | signed-in users | none |
| public.devices | device, family assignment, status | own; owner/admin see family and pending | name; rest via functions |
| public.blocking_categories | system catalog | active ones | service_role only |
| public.category_entries | domains and app ids of a category | of active categories | service_role only |
| public.blocking_rules | rule intent, personal XOR family, revision | managers; users of assigned devices | functions only |
| public.rule_targets | category, domain, app or iOS selection | as rule; others' iOS selections: managers only | functions only |
| public.rule_device_assignments | rule to device | managers; own device | functions only |
| public.rule_schedules | weekdays, local window, IANA zone | as rule | functions only |
| public.enforcement_policies | immutable per-device policy versions | own; family owner/admin for family scope | worker function only |
| public.device_sync_states | target/applied version, status, errors | own device; owner/admin for family device | functions only |
| public.accountability_partners | partnership, consent, state | both sides, hash excluded | functions only |
| public.unlock_requests | unlock state machine | requester; approvers via function | functions only |
| public.unlock_decisions | append-only history | requester; own decisions | triggers only |
| public.activity_logs | minimised events | own rows | server ingest and triggers |
| public.daily_usage_stats | daily counts per device | own rows; family totals via function | triggers only |
| public.subscription_plans | plan scope and quotas | active plans | migrations only |
| public.subscriptions | user XOR family entitlement period | own; family owner/admin | functions only |
| public.payment_records | order, payment, amount, status | payer only, limited columns | server functions only |
| private.webhook_events | event ID, hash, outcome | service_role read | server function only |
| private.policy_generation_jobs | policy build outbox | service_role read | triggers and worker functions |
| private.device_credentials | secret hashes | none | server functions only |
| private.audit_events | security events | service_role read | definer functions only |

"Manager" = owner of a personal rule, or owner/admin of the rule's family.

## Functions (authenticated)
ensure_my_profile, create_family, create_family_invitation, revoke_family_invitation,
accept_family_invitation, list_family_members, change_family_member_role,
transfer_family_ownership, remove_family_member, archive_family, register_device,
request_device_family_assignment, cancel_device_family_request,
decide_device_family_request, unassign_family_device, revoke_device,
create_blocking_rule, update_blocking_rule, delete_blocking_rule, add_rule_target,
remove_rule_target, assign_rule_to_device, unassign_rule_from_device, add_rule_schedule,
update_rule_schedule, delete_rule_schedule, invite_accountability_partner,
accept_accountability_invitation, revoke_accountability_partner, list_my_accountability_partners,
set_rule_unlock_policy, create_unlock_request, decide_unlock_request, complete_unlock_cooldown,
cancel_unlock_request, revoke_unlock, list_unlock_requests_for_approval, get_family_usage_summary, cancel_subscription,
get_quota_status, account_deletion_blockers (also service_role).

## Functions (service_role only)
issue_device_credential, verify_device_credential, revoke_device_credentials,
claim_policy_jobs, get_policy_build_input, complete_policy_job, fail_policy_job,
retry_failed_policy_job, get_policy_job_health, reconcile_policy_jobs,
fetch_device_policy, report_device_sync, reset_device_sync_state, mark_stale_device_syncs, advance_unlock_requests, ingest_device_activity,
record_payment_order, record_verified_payment, process_payment_webhook, expire_subscriptions,
purge_expired_activity.

## Status values
- subscription: pending, active, past_due, cancelled, expired.
- payment: created, failed, captured, refunded.
- webhook event: processed, ignored, failed, rejected.
- membership: active, left (reserved), removed. "Active" = status active and family active.
- device: active, revoked (terminal). Quota counting uses active only.
- sync state: pending, applied, failed, stale, revoked.
- job: pending, processing, succeeded, failed, superseded, cancelled.
- partnership: pending, active, revoked.
- unlock: pending, cooling_down, approved, rejected, expired, cancelled, revoked.

## Schedule semantics
- `days_of_week`: ISO 1 (Monday) to 7 (Sunday), the day on which the window starts.
- `end_time` earlier than `start_time` = overnight, ends the next day. `00:00`-`24:00` = full day.
- Equal start and end is rejected. Times are wall-clock in `timezone`.
- A rule with no schedule applies at all times while enabled.
- DST behaviour is defined in `POLICY_SYNC.md`.

## Target identifiers
| Platform | Accepted `app_identifier` |
|---|---|
| android | package name |
| macos | bundle id |
| windows | `name.exe` or Store AUMID, stored lower-case |
| ios | none; use `ios_selection` (opaque reference) |
| chrome, edge, firefox | none; domains only |

Domains are lower-case host names (use punycode for international names).

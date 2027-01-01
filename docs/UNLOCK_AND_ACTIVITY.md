# Unlock workflows, accountability and activity (Phase 4)

All timing uses database server time. "Day" means the UTC day.

## Unlock modes (`blocking_rules.unlock_mode`, set with `set_rule_unlock_policy`)
| Mode | Standard request |
|---|---|
| flexible | approved immediately |
| timed | refused until `locked_until`, then approved. A running lock cannot be changed |
| cooldown (default) | 30 minute wait, then the requester calls `complete_unlock_cooldown` |
| accountability | the assigned partner approves |

An emergency request works in any mode, lasts 15 minutes and is limited to one per user per day.
A family member (role `member`) needs owner/admin approval for a family rule.
A granted standard unlock lasts `unlock_window_minutes` (default 15).

## States
Initial: `pending`, `cooling_down` or `approved`.

| From | To |
|---|---|
| pending | approved, rejected, cancelled, expired |
| cooling_down | approved, cancelled, expired, revoked |
| approved | expired, revoked |

`rejected`, `expired`, `cancelled` and `revoked` are final. A trigger enforces this for every writer.

- Expiry: pending after 24 hours; cooldown 24 hours after it ends; approved when the window ends.
  Schedule `advance_unlock_requests()` (service_role), every minute or so.
- Cancel: the requester, while pending or cooling down.
- Revoke: requester, assigned partner or family owner/admin (approved); partner or owner/admin
  can also stop a cooldown.
- Duplicate: one open request per rule and device.
- Disabling or deleting a rule, changing its mode, or removing the device assignment ends open
  requests. Revoking a partnership cancels its pending requests; granted windows run out.
- The daily emergency slot is used once approved, even if later revoked. Rejected, cancelled or
  never-approved requests free it.

## Policy delivery
Granting, revoking or expiring an unlock queues a policy job. The build input has
`unlocks: [{rule_id, request_id, expires_at}]`. The compiler must copy it, and the client must
stop lifting the rule at `expires_at`, also when offline.

## Accountability partners
`invite_accountability_partner` (send SHA-256 of a random token), `accept_accountability_invitation`,
`revoke_accountability_partner` (either side), `list_my_accountability_partners`.
A partner for a family rule must be an owner/admin of that family. Approvers use
`list_unlock_requests_for_approval`; they have no table access to requests.

## Activity and statistics
- The trusted server calls `ingest_device_activity` with the device secret hash, 1-100 events:
  `client_event_id, event_type (block_attempt|enforcement), event_code, rule_id, domain?`.
  Other keys are refused. A domain the rule does not list is dropped.
- Rule, unlock, device, sync and security activity is derived from audit events and sync reports.
- `daily_usage_stats` is rolled up by trigger. Events count on the day the server receives them.
- Users read only their own rows. Family owner/admin use `get_family_usage_summary`
  (per-member totals, family scope only, at most 90 days).

## Retention (temporary setup dependency)
**Nothing deletes old rows yet.** Phase 5 must install and test the 90-day cleanup for
`activity_logs` and `daily_usage_stats`. Do not go to production without it.

## Limits
- **Direct edits bypass the unlock workflow.** A rule manager can still disable, delete or edit a
  rule, unassign it, or change a non-timed mode. For a personal rule that manager is the user.
- A user can make a second account and invite it as their own partner.
- The device enforces unlock expiry with its own clock when offline.
- Device-reported activity is the device's claim.

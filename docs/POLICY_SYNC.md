# Policy generation and device sync

## Flow
1. A rule, target, schedule, assignment, category or device change inserts or merges a job in
   `private.policy_generation_jobs` inside the same transaction.
2. The trusted worker: `claim_policy_jobs` > `get_policy_build_input` > compile >
   `complete_policy_job` (or `fail_policy_job` with a short error code).
3. The device, through the server: `fetch_device_policy` > enforce > `report_device_sync`.

SQL only queues and stores. Compilation happens in the worker. Delivery is not enforcement;
only a device report sets applied status.

## Server rules
- Call these functions with the service_role key from the server only. Never ship that key.
- Generate device secrets with 32+ random bytes; pass only their SHA-256.
- Check that the signed-in user may manage a device before `issue_device_credential` or
  `reset_device_sync_state`.
- Do not log document contents or secrets.

## Document (schema_version 1)
`device_id`, `platform`, `scope {type, id}`, `expires_at` (null = no expiry) and `rules[]`:
`rule_id`, `revision`, `domains`, `apps`, `ios_selections`, `schedules[]`
(`days_of_week`, `start_time`, `end_time`, `timezone`, `overnight`).
Only enabled, assigned, in-scope rules are included. The version is outside the document.
Verify `checksum_hex` as SHA-256 of the exact `document_text` bytes.

## Time semantics
- ISO weekdays; the day on which the window starts. `overnight` ends the next day.
- No schedules = always active.
- DST: a skipped local start or end moves to the next valid instant. For a repeated time,
  start at the first occurrence and end at the last.

## Offline
Keep the last valid policy and apply schedules with the device clock. A changed clock can
bypass this. If `fetch_device_policy` returns no row, keep the last valid policy.
After a scope change the old policy stays on the device until the new one is fetched.

## Reports
Keep a persistent, increasing sequence number. After a reinstall the server calls
`reset_device_sync_state`. Failed reports carry a short error code.

## Removal and revocation
Revoking a device cancels its jobs, revokes its credentials and marks its state `revoked`.
It cannot fetch or report. An offline device may keep enforcing its last policy.

## Platform adaptation (to verify when each client is built)
| Platform | Adaptation | Main limits |
|---|---|---|
| android | apps by package, domains through a local VPN or accessibility service | permission removal, uninstall, battery limits |
| ios | Screen Time / Family Controls with local selection refs | needs Apple entitlement and authorisation |
| windows | process and domain filtering by an agent | admin users can stop it |
| macos | bundle ids; system extension for network filtering | needs approval and entitlements |
| chrome, edge, firefox | domains only, declarative network rules | covers that browser only; can be disabled |

## Operations
- Failed jobs: `get_policy_job_health`, then `retry_failed_policy_job`.
- Rebuild everything: `reconcile_policy_jobs(false)`.
- Schedule `mark_stale_device_syncs` from the server (or `pg_cron` if enabled).
- Old jobs and policy versions are not purged yet; retention is an open decision.

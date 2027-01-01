# Security notes, assumptions, open decisions

## Controls
- No anon grants; RLS on every table; writes to families/devices go through definer functions
  with empty search_path and restricted EXECUTE.
- Invitation and device secrets stored only as SHA-256. Secrets must be random (32+ bytes).
- Audit is append-only for API roles and by trigger. A database superuser/owner can still
  disable triggers; it is not tamper-proof against them.

## Assumptions made (please confirm)
1. Only the owner can invite, promote or demote admins. Admins can invite and remove members only.
2. A member's device joins a family only after the member requests it and owner/admin approves.
3. Family devices can be revoked or unassigned only by owner/admin.
4. Invitations may optionally be bound to a verified email. Max lifetime 30 days, default 7.
5. When membership ends, devices are detached to personal scope, even if that exceeds the quota.
6. Device credentials default to 90 days; rotation keeps a 5 minute overlap.

## Open decisions
- Can a member leave a family on their own? Not built, to stop a member escaping family rules.
  Account deletion still removes them.
- Can one user belong to several families? Currently allowed.
- Audit retention period is not defined yet.
- Owner cannot delete their account until they transfer ownership or archive the family.
  The application must guide this.

## Limits and risks
- SQL cannot stop uninstall, OS permission removal or offline clock changes.
- A failed invitation attempt leaves no audit row (transaction rolls back). Rate limit in Next.js.
- Device credential functions trust the server to check user ownership first.
- No quotas yet (later phase): a user can register unlimited devices/families for now.

## Phase 2: controls
- Rule tables have no client write grants; writes go through definer functions.
- Device eligibility is enforced by triggers (so direct server inserts are checked too),
  with a share lock on the device. Lock order: family/profile, device, rule.
- Members cannot edit, delete, disable or unassign family rules.
- iOS Screen Time tokens are never stored; only a random reference made by the app.

## Phase 2: assumptions made (please confirm)
1. Categories are a system catalog managed by the server; no user-made categories.
   No categories are seeded.
2. Family members see a family rule only when it is assigned to one of their devices.
3. When a device joins or leaves a family, or is revoked, assignments and iOS selections that
   no longer match its scope are deleted (audited). They are not restored automatically.
4. A rule with no schedule is always on.

## Phase 2: open items and limits
- Rule modes (flexible, timed, cooldown, accountability) are not in the Phase 2 scope and have
  no column yet; they need a forward migration before unlock behaviour is built.
- Plan quotas (Free: 10 personal rules) are not enforced until billing tables exist.
- Change capture was a no-op until Phase 3 (0015). Earlier changes are not replayed; 0018
  queues one build per existing active device.
- `revision` counts rule, target, schedule and assignment changes, not category catalog changes.
- A browser extension covers only its own browser. iOS enforcement needs Apple's Family
  Controls entitlement and on-device authorisation.
- Concurrent-session races were reasoned about but not load tested.

## Phase 3: controls
- Policy rows cannot be updated, deleted or truncated (trigger), except deletion along with
  their device. A database owner can still disable triggers.
- Clients have read-only access. service_role can only write through definer functions.
- A personal-scope policy is never readable by family admins.
- Device reports need a valid credential, a higher sequence number, a non-older version and
  the matching checksum.

## Phase 3: assumptions made (please confirm)
1. One policy per device (not one per user or family). Versions count per device.
2. A family member can read the family-scope policy of their own device.
3. An unchanged compiled document does not create a new version.
4. Jobs retry 8 times with exponential backoff (30 seconds, capped at 1 hour), then stay failed.
5. Default stale threshold is 24 hours; the server must schedule `mark_stale_device_syncs`.

## Phase 3: limits and risks
- No worker exists yet, so nothing is published until the Next.js server is built.
- `applied` is the device's own claim. A modified client can report falsely.
- The checksum detects corruption; it is not a signature.
- Concurrency was designed for (row locks, skip locked, unique indexes) but not load tested.
  A rare deadlock between concurrent changes is possible; callers should retry on 40P01.

## Phase 4: controls
- Unlock, decision, activity and statistics tables have no client write grants.
- A trigger enforces the unlock state machine and cooldown for every writer; decisions are append-only.
- The requester can never approve. Family admins see totals, not member activity rows.
- No URLs or free text in activity or decisions; reasons are a fixed code list.

## Phase 4: assumptions made (please confirm)
1. Rules have an unlock mode (new columns); existing and new rules default to `cooldown`.
2. A granted standard unlock lasts 15 minutes by default (1-1440 per rule).
3. Pending requests expire after 24 hours; a finished cooldown can be used for 24 hours.
4. The emergency day is the UTC day, counted per user across personal and family rules.
5. Only role `member` needs approval for a family emergency; owner and admin are immediate.
6. An accountability partner for a family rule must be an owner/admin of that family.
7. A cooldown does not unlock by itself; the requester activates it.
8. Anyone with the token (and the bound email, if set) can accept a partner invitation.

## Phase 4: open items and risks
- **Rule edits bypass unlocks:** managers can still disable, delete, unassign or change a
  non-timed unlock mode. Blocking this changes Phase 2 behaviour and needs a product decision.
- The 90-day retention job is not installed until Phase 5.
- No rate limit on unlock requests or activity ingestion; add it in Next.js.
- Audit events from before Phase 4 are not copied to activity logs.
- Concurrency was designed for but not load tested; retry on 40P01.

## Phase 5: controls
- Billing tables have no client write grants. Payment outcomes are recorded only by service_role.
- Quotas are triggers with a lock on the profile or family row, so server writes are checked too.
  Quota-checked writes reject REPEATABLE READ isolation.
- 0029 removes PUBLIC/anon execute rights and asserts RLS, grants and search_path. It checks
  only the state at apply time; later migrations must keep it.

## Phase 5: assumptions made (please confirm)
1. A family without a running Family plan cannot add members, invitations, rules or devices.
2. past_due and cancelled keep access until the paid period ends. No grace period.
3. Only full refunds are recorded; a refund removes that payment's period.
4. Only the family owner buys or cancels the Family plan; owner/admin can see it.
5. Pending invitations do not count toward the six members.
6. Detaching a device to personal scope is allowed even when it exceeds the personal quota.
7. Disabled rules count toward the rule limit.

## Phase 5: open items and risks
- Prices, billing intervals and audit/payment retention periods are not decided.
- The server must verify Razorpay signatures and order amounts; SQL cannot.
- Webhook events have no purge yet.
- Quota concurrency was tested with four parallel device registrations only.
- "No quotas yet" and "retention job not installed" in the earlier notes are now resolved.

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
- Change capture is a no-op hook (`private.on_policy_change`). Nothing is queued until Phase 3,
  which must add the outbox and build reconciliation jobs for all existing rules and devices.
- `revision` counts rule, target, schedule and assignment changes, not category catalog changes.
- A browser extension covers only its own browser. iOS enforcement needs Apple's Family
  Controls entitlement and on-device authorisation.
- Concurrent-session races were reasoned about but not load tested.

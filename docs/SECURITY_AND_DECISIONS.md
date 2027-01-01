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

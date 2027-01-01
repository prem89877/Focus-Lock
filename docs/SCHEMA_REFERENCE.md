# Schema reference (Phase 1)

Column types, constraints and indexes are defined in the migrations; this is the map.

| Table | Holds | Client read | Client write |
|---|---|---|---|
| public.profiles | identity mirror (email nullable) | self | display_name, timezone |
| public.families | family, active/archived | active members | name (owner/admin) |
| public.family_memberships | role, status, history | self; owner/admin see family | functions only |
| public.family_invitations | token hash, expiry, state | owner/admin, hash excluded | functions only |
| public.platforms | platform lookup | signed-in users | none |
| public.devices | device, family assignment, status | own; owner/admin see family and pending | name; rest via functions |
| private.device_credentials | secret hashes | none | server functions only |
| private.audit_events | security events | service_role read | definer functions only |

## Functions (authenticated)
ensure_my_profile, create_family, create_family_invitation, revoke_family_invitation,
accept_family_invitation, list_family_members, change_family_member_role,
transfer_family_ownership, remove_family_member, archive_family, register_device,
request_device_family_assignment, cancel_device_family_request,
decide_device_family_request, unassign_family_device, revoke_device.

## Functions (service_role only)
issue_device_credential, verify_device_credential, revoke_device_credentials.

## Status values
- membership: active, left (reserved), removed. "Active" = status active and family active.
- device: active, revoked (terminal). Quota counting (later) uses active only.

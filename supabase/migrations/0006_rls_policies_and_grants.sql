-- Purpose: explicit grants and RLS policies. No anon access. Writes go through functions (0007, 0008).
begin;

revoke all on public.profiles, public.families, public.family_memberships,
  public.family_invitations, public.platforms, public.devices
  from public, anon, authenticated;
grant all on public.profiles, public.families, public.family_memberships,
  public.family_invitations, public.platforms, public.devices
  to service_role;

grant select on public.profiles, public.families, public.family_memberships,
  public.platforms, public.devices to authenticated;
grant update (display_name, timezone) on public.profiles to authenticated;
grant update (name) on public.families to authenticated;
grant update (name) on public.devices to authenticated;
-- token_hash is deliberately not granted.
grant select (id, family_id, invited_by, invited_email, role, expires_at, accepted_at,
  accepted_by, revoked_at, revoked_by, created_at, updated_at)
  on public.family_invitations to authenticated;

create policy profiles_select_self on public.profiles for select to authenticated
  using (id = (select auth.uid()));
create policy profiles_update_self on public.profiles for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

create policy families_select_member on public.families for select to authenticated
  using (private.is_family_member(id));
create policy families_update_manager on public.families for update to authenticated
  using (private.has_family_role(id, array['owner','admin']))
  with check (private.has_family_role(id, array['owner','admin']));

create policy family_memberships_select on public.family_memberships for select to authenticated
  using (user_id = (select auth.uid())
         or private.has_family_role(family_id, array['owner','admin']));

create policy family_invitations_select_manager on public.family_invitations for select to authenticated
  using (private.has_family_role(family_id, array['owner','admin']));

create policy platforms_select_all on public.platforms for select to authenticated
  using (true);

create policy devices_select on public.devices for select to authenticated
  using (user_id = (select auth.uid())
         or (family_id is not null and private.has_family_role(family_id, array['owner','admin']))
         or (family_requested_id is not null and private.has_family_role(family_requested_id, array['owner','admin'])));
create policy devices_update_name on public.devices for update to authenticated
  using (status = 'active' and (user_id = (select auth.uid())
         or (family_id is not null and private.has_family_role(family_id, array['owner','admin']))))
  with check (status = 'active' and (user_id = (select auth.uid())
         or (family_id is not null and private.has_family_role(family_id, array['owner','admin']))));

commit;

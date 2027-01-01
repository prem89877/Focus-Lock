-- Purpose: read grants and RLS for rules. No anon access. Writes go through functions (0013).
begin;

-- Manager: owner of a personal rule, or owner/admin of the rule's family.
create function private.is_rule_manager(p_rule_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.blocking_rules r
    where r.id = p_rule_id
      and (r.user_id = auth.uid()
           or (r.family_id is not null and private.has_family_role(r.family_id, array['owner','admin']))));
$$;

-- Viewer: a manager, or the user of a device the rule is assigned to.
create function private.can_view_rule(p_rule_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.is_rule_manager(p_rule_id) or exists (
    select 1 from public.rule_device_assignments a
    join public.devices d on d.id = a.device_id
    where a.rule_id = p_rule_id and d.user_id = auth.uid() and d.status = 'active');
$$;

create function private.is_own_device(p_device_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.devices where id = p_device_id and user_id = auth.uid());
$$;

grant all on public.blocking_rules, public.rule_targets,
  public.rule_device_assignments, public.rule_schedules to service_role;
grant select on public.blocking_rules, public.rule_targets,
  public.rule_device_assignments, public.rule_schedules to authenticated;

create policy blocking_rules_select on public.blocking_rules for select to authenticated
  using (private.can_view_rule(id));

create policy rule_targets_select on public.rule_targets for select to authenticated
  using (private.can_view_rule(rule_id)
         and (ios_selection_device_id is null
              or private.is_own_device(ios_selection_device_id)
              or private.is_rule_manager(rule_id)));

create policy rule_device_assignments_select on public.rule_device_assignments for select to authenticated
  using (private.is_rule_manager(rule_id) or private.is_own_device(device_id));

create policy rule_schedules_select on public.rule_schedules for select to authenticated
  using (private.can_view_rule(rule_id));

do $$
declare f text;
begin
  foreach f in array array[
    'private.is_rule_manager(uuid)',
    'private.can_view_rule(uuid)',
    'private.is_own_device(uuid)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to authenticated, service_role', f);
  end loop;
end $$;

commit;

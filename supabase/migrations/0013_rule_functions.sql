-- Purpose: the only client write path for rules, targets, assignments and schedules.
-- Lock order everywhere: family (or profile) -> device -> rule.
begin;

-- Locks the rule's scope and checks that the caller manages it. Unknown rules and
-- other people's rules give the same error.
create function private.authorize_rule(p_rule_id uuid) returns public.blocking_rules
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_user(); v_rule public.blocking_rules%rowtype;
begin
  select * into v_rule from public.blocking_rules where id = p_rule_id;
  if v_rule.family_id is not null then
    perform private.lock_family_as(v_rule.family_id, array['owner','admin']);
  elsif v_rule.user_id = v_uid then
    perform 1 from public.profiles where id = v_uid for no key update;
  else
    raise exception 'not allowed' using errcode = '42501';
  end if;
  return v_rule;
end $$;

create function private.lock_rule(p_rule_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from public.blocking_rules where id = p_rule_id for no key update;
  if not found then raise exception 'not allowed' using errcode = '42501'; end if;
end $$;

-- p_family_id null = personal rule for the caller.
create function public.create_blocking_rule(p_name text, p_family_id uuid default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_user(); v_id uuid;
begin
  if p_family_id is null then
    perform public.ensure_my_profile();
    -- Same lock a later plan-quota check will need.
    perform 1 from public.profiles where id = v_uid for no key update;
  else
    perform private.lock_family_as(p_family_id, array['owner','admin']);
  end if;
  insert into public.blocking_rules (user_id, family_id, name, created_by)
  values (case when p_family_id is null then v_uid end, p_family_id, btrim(p_name), v_uid)
  returning id into v_id;
  perform private.record_audit_event('rule.created', 'blocking_rule', v_id, p_family_id);
  return v_id;
end $$;

-- Null arguments keep the current value.
create function public.update_blocking_rule(
  p_rule_id uuid, p_name text default null, p_is_enabled boolean default null
) returns void
language plpgsql security definer set search_path = '' as $$
declare v_rule public.blocking_rules := private.authorize_rule(p_rule_id);
begin
  update public.blocking_rules
     set name = coalesce(btrim(p_name), name), is_enabled = coalesce(p_is_enabled, is_enabled)
   where id = p_rule_id;
  perform private.record_audit_event('rule.updated', 'blocking_rule', p_rule_id, v_rule.family_id);
end $$;

create function public.delete_blocking_rule(p_rule_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_rule public.blocking_rules := private.authorize_rule(p_rule_id);
begin
  delete from public.blocking_rules where id = p_rule_id;
  perform private.record_audit_event('rule.deleted', 'blocking_rule', p_rule_id, v_rule.family_id);
end $$;

create function public.add_rule_target(
  p_rule_id uuid,
  p_target_type text,
  p_category_id uuid default null,
  p_domain text default null,
  p_platform_code text default null,
  p_app_identifier text default null,
  p_ios_selection_ref uuid default null,
  p_ios_device_id uuid default null
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_rule public.blocking_rules := private.authorize_rule(p_rule_id); v_platform uuid; v_id uuid;
begin
  if p_platform_code is not null then
    select id into v_platform from public.platforms where code = p_platform_code and is_active;
    if v_platform is null then raise exception 'unknown platform' using errcode = '22023'; end if;
  end if;
  if p_ios_device_id is not null then
    perform 1 from public.devices where id = p_ios_device_id for share;
  end if;
  perform private.lock_rule(p_rule_id);
  insert into public.rule_targets (rule_id, target_type, category_id, domain, platform_id,
    app_identifier, ios_selection_ref, ios_selection_device_id)
  values (p_rule_id, p_target_type, p_category_id, lower(btrim(p_domain)), v_platform,
    case when p_platform_code = 'windows' then lower(btrim(p_app_identifier))
         else btrim(p_app_identifier) end,
    p_ios_selection_ref, p_ios_device_id)
  returning id into v_id;
  perform private.record_audit_event('rule.target_added', 'blocking_rule', p_rule_id, v_rule.family_id,
    jsonb_build_object('target_id', v_id, 'type', p_target_type));
  return v_id;
end $$;

create function public.remove_rule_target(p_target_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_rule public.blocking_rules; v_rule_id uuid;
begin
  select rule_id into v_rule_id from public.rule_targets where id = p_target_id;
  v_rule := private.authorize_rule(v_rule_id);
  perform private.lock_rule(v_rule_id);
  delete from public.rule_targets where id = p_target_id;
  perform private.record_audit_event('rule.target_removed', 'blocking_rule', v_rule_id, v_rule.family_id,
    jsonb_build_object('target_id', p_target_id));
end $$;

-- Idempotent: assigning twice returns the existing assignment.
create function public.assign_rule_to_device(p_rule_id uuid, p_device_id uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_rule public.blocking_rules := private.authorize_rule(p_rule_id); v_id uuid;
begin
  perform 1 from public.devices where id = p_device_id for share;
  perform private.lock_rule(p_rule_id);
  select id into v_id from public.rule_device_assignments
   where rule_id = p_rule_id and device_id = p_device_id;
  if v_id is null then
    insert into public.rule_device_assignments (rule_id, device_id, assigned_by)
    values (p_rule_id, p_device_id, auth.uid()) returning id into v_id;
    perform private.record_audit_event('rule.device_assigned', 'blocking_rule', p_rule_id, v_rule.family_id,
      jsonb_build_object('device_id', p_device_id));
  end if;
  return v_id;
end $$;

create function public.unassign_rule_from_device(p_rule_id uuid, p_device_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_rule public.blocking_rules := private.authorize_rule(p_rule_id);
begin
  perform 1 from public.devices where id = p_device_id for share;
  perform private.lock_rule(p_rule_id);
  delete from public.rule_device_assignments where rule_id = p_rule_id and device_id = p_device_id;
  if not found then raise exception 'assignment not found' using errcode = '22023'; end if;
  perform private.record_audit_event('rule.device_unassigned', 'blocking_rule', p_rule_id, v_rule.family_id,
    jsonb_build_object('device_id', p_device_id));
end $$;

create function public.add_rule_schedule(
  p_rule_id uuid, p_days smallint[], p_start time, p_end time, p_timezone text
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_rule public.blocking_rules := private.authorize_rule(p_rule_id); v_id uuid;
begin
  perform private.lock_rule(p_rule_id);
  insert into public.rule_schedules (rule_id, days_of_week, start_time, end_time, timezone)
  values (p_rule_id, p_days, p_start, p_end, p_timezone) returning id into v_id;
  perform private.record_audit_event('rule.schedule_added', 'blocking_rule', p_rule_id, v_rule.family_id,
    jsonb_build_object('schedule_id', v_id));
  return v_id;
end $$;

create function public.update_rule_schedule(
  p_schedule_id uuid, p_days smallint[], p_start time, p_end time, p_timezone text
) returns void
language plpgsql security definer set search_path = '' as $$
declare v_rule public.blocking_rules; v_rule_id uuid;
begin
  select rule_id into v_rule_id from public.rule_schedules where id = p_schedule_id;
  v_rule := private.authorize_rule(v_rule_id);
  perform private.lock_rule(v_rule_id);
  update public.rule_schedules
     set days_of_week = p_days, start_time = p_start, end_time = p_end, timezone = p_timezone
   where id = p_schedule_id;
  perform private.record_audit_event('rule.schedule_updated', 'blocking_rule', v_rule_id, v_rule.family_id,
    jsonb_build_object('schedule_id', p_schedule_id));
end $$;

create function public.delete_rule_schedule(p_schedule_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_rule public.blocking_rules; v_rule_id uuid;
begin
  select rule_id into v_rule_id from public.rule_schedules where id = p_schedule_id;
  v_rule := private.authorize_rule(v_rule_id);
  perform private.lock_rule(v_rule_id);
  delete from public.rule_schedules where id = p_schedule_id;
  perform private.record_audit_event('rule.schedule_removed', 'blocking_rule', v_rule_id, v_rule.family_id,
    jsonb_build_object('schedule_id', p_schedule_id));
end $$;

revoke all on function private.authorize_rule(uuid) from public, anon, authenticated;
revoke all on function private.lock_rule(uuid) from public, anon, authenticated;

do $$
declare f text;
begin
  foreach f in array array[
    'public.create_blocking_rule(text,uuid)',
    'public.update_blocking_rule(uuid,text,boolean)',
    'public.delete_blocking_rule(uuid)',
    'public.add_rule_target(uuid,text,uuid,text,text,text,uuid,uuid)',
    'public.remove_rule_target(uuid)',
    'public.assign_rule_to_device(uuid,uuid)',
    'public.unassign_rule_from_device(uuid,uuid)',
    'public.add_rule_schedule(uuid,smallint[],time,time,text)',
    'public.update_rule_schedule(uuid,smallint[],time,time,text)',
    'public.delete_rule_schedule(uuid)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

commit;

-- Purpose: rule-to-device assignments, schedules, cleanup when a device changes scope.
begin;

create table public.rule_device_assignments (
  id          uuid primary key default gen_random_uuid(),
  rule_id     uuid not null constraint rule_device_assignments_rule_fk
                references public.blocking_rules(id) on delete cascade,
  device_id   uuid not null constraint rule_device_assignments_device_fk
                references public.devices(id) on delete cascade,
  assigned_by uuid constraint rule_device_assignments_assigned_by_fk
                references public.profiles(id) on delete set null,
  created_at  timestamptz not null default now(),
  constraint rule_device_assignments_uq unique (rule_id, device_id)
);
create index rule_device_assignments_device_idx      on public.rule_device_assignments (device_id);
create index rule_device_assignments_assigned_by_idx on public.rule_device_assignments (assigned_by);

-- A rule with no schedule row applies at all times.
create table public.rule_schedules (
  id           uuid primary key default gen_random_uuid(),
  rule_id      uuid not null constraint rule_schedules_rule_fk
                 references public.blocking_rules(id) on delete cascade,
  days_of_week smallint[] not null,  -- ISO: 1 = Monday ... 7 = Sunday; the day the window STARTS
  start_time   time not null,        -- local wall-clock time in "timezone"
  end_time     time not null,        -- 24:00 = end of the start day
  timezone     text not null,        -- IANA name, for example Asia/Kolkata
  is_overnight boolean not null generated always as (end_time < start_time) stored,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  constraint rule_schedules_days_chk check (
    array_ndims(days_of_week) = 1
    and cardinality(days_of_week) between 1 and 7
    and array_position(days_of_week, null) is null
    and days_of_week <@ array[1,2,3,4,5,6,7]::smallint[]),
  constraint rule_schedules_time_chk check (start_time < time '24:00' and start_time <> end_time)
);
create index rule_schedules_rule_idx on public.rule_schedules (rule_id);

create function private.is_valid_timezone(p_timezone text) returns boolean
language sql stable set search_path = '' as $$
  select coalesce(
    (p_timezone = 'UTC' or (p_timezone like '%/%'
       and p_timezone not like 'posix/%' and p_timezone not like 'right/%'))
    and exists (select 1 from pg_catalog.pg_timezone_names z where z.name = p_timezone), false);
$$;

create function private.guard_rule_schedule() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and new.rule_id <> old.rule_id then
    raise exception 'a schedule cannot move to another rule' using errcode = '23514';
  end if;
  if not private.is_valid_timezone(new.timezone) then
    raise exception 'unknown IANA time zone' using errcode = '23514';
  end if;
  -- Sorted and de-duplicated. Arrays with nulls are left for the CHECK constraint to reject.
  if array_position(new.days_of_week, null) is null and cardinality(new.days_of_week) > 0 then
    new.days_of_week := array(select distinct d from unnest(new.days_of_week) d order by d);
  end if;
  return new;
end $$;

create function private.guard_rule_assignment() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform private.assert_device_eligible(new.rule_id, new.device_id);
  return new;
end $$;

create function private.capture_rule_child_change() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_row jsonb := to_jsonb(case when tg_op = 'DELETE' then old else new end);
begin
  perform private.touch_rule((v_row ->> 'rule_id')::uuid);
  perform private.on_policy_change(tg_table_name, tg_op, (v_row ->> 'rule_id')::uuid,
    (v_row ->> 'device_id')::uuid, null);
  return null;
end $$;

-- A device that leaves the rule's scope (joins or leaves a family, or is revoked)
-- loses the assignments and iOS selections that no longer match. Audited.
create function private.prune_device_rule_links() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_assignments integer; v_selections integer;
begin
  delete from public.rule_device_assignments a using public.blocking_rules r
   where a.device_id = new.id and r.id = a.rule_id
     and not coalesce(new.status = 'active' and (
           (r.user_id = new.user_id and new.family_id is null)
           or r.family_id = new.family_id), false);
  get diagnostics v_assignments = row_count;

  delete from public.rule_targets t using public.blocking_rules r
   where t.ios_selection_device_id = new.id and r.id = t.rule_id
     and not coalesce(new.status = 'active' and (
           (r.user_id = new.user_id and new.family_id is null)
           or r.family_id = new.family_id), false);
  get diagnostics v_selections = row_count;

  if v_assignments + v_selections > 0 then
    perform private.record_audit_event('rule.assignments_pruned', 'device', new.id,
      coalesce(new.family_id, old.family_id),
      jsonb_build_object('assignments', v_assignments, 'ios_selections', v_selections));
  end if;
  return null;
end $$;

create trigger rule_schedules_guard before insert or update on public.rule_schedules
  for each row execute function private.guard_rule_schedule();
create trigger rule_schedules_set_updated_at before update on public.rule_schedules
  for each row execute function private.set_updated_at();
create trigger rule_schedules_capture after insert or update or delete on public.rule_schedules
  for each row execute function private.capture_rule_child_change();

create trigger rule_device_assignments_guard
  before insert or update of rule_id, device_id on public.rule_device_assignments
  for each row execute function private.guard_rule_assignment();
create trigger rule_device_assignments_capture
  after insert or delete or update of rule_id, device_id on public.rule_device_assignments
  for each row execute function private.capture_rule_child_change();

create trigger devices_prune_rule_links after update of family_id, status on public.devices
  for each row when (old.family_id is distinct from new.family_id or old.status is distinct from new.status)
  execute function private.prune_device_rule_links();

-- RLS is enabled here; grants and policies are in 0012 (no access until then).
alter table public.rule_device_assignments enable row level security;
alter table public.rule_schedules enable row level security;
revoke all on public.rule_device_assignments, public.rule_schedules from public, anon, authenticated;

do $$
declare f text;
begin
  foreach f in array array[
    'private.is_valid_timezone(text)',
    'private.guard_rule_schedule()',
    'private.guard_rule_assignment()',
    'private.capture_rule_child_change()',
    'private.prune_device_rule_links()'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
  end loop;
end $$;

commit;

-- Purpose: blocking rules (personal XOR family scope), normalized targets, change-capture hook.
begin;

-- Change-capture hook. Deliberately a NO-OP: nothing is queued until Phase 3 replaces
-- this function (create or replace, in a new migration) with an outbox insert, and
-- builds reconciliation jobs for all rules/devices that already exist.
create function private.on_policy_change(
  p_source text, p_operation text, p_rule_id uuid, p_device_id uuid, p_category_id uuid
) returns void
language plpgsql security definer set search_path = '' as $$
begin
  null;
end $$;

create table public.blocking_rules (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid constraint blocking_rules_user_fk references public.profiles(id) on delete cascade,
  family_id  uuid constraint blocking_rules_family_fk references public.families(id) on delete cascade,
  name       text not null,
  is_enabled boolean not null default true,
  revision   bigint not null default 1,  -- bumped on every policy-affecting change
  created_by uuid constraint blocking_rules_created_by_fk references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint blocking_rules_scope_xor_chk check (num_nonnulls(user_id, family_id) = 1),
  constraint blocking_rules_name_chk check (char_length(btrim(name)) between 1 and 100)
);
create index blocking_rules_user_idx       on public.blocking_rules (user_id) where user_id is not null;
create index blocking_rules_family_idx     on public.blocking_rules (family_id) where family_id is not null;
create index blocking_rules_created_by_idx on public.blocking_rules (created_by);

create table public.rule_targets (
  id                      uuid primary key default gen_random_uuid(),
  rule_id                 uuid not null constraint rule_targets_rule_fk
                            references public.blocking_rules(id) on delete cascade,
  target_type             text not null,
  category_id             uuid constraint rule_targets_category_fk references public.blocking_categories(id),
  domain                  text,
  platform_id             uuid constraint rule_targets_platform_fk references public.platforms(id),
  app_identifier          text,
  -- Random id chosen by the iOS app. The Screen Time tokens themselves stay on the device.
  ios_selection_ref       uuid,
  ios_selection_device_id uuid constraint rule_targets_ios_device_fk
                            references public.devices(id) on delete cascade,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),
  constraint rule_targets_type_chk check (target_type in ('category','domain','app','ios_selection')),
  constraint rule_targets_shape_chk check (
    case target_type
      when 'category' then category_id is not null
        and num_nonnulls(domain, platform_id, app_identifier, ios_selection_ref, ios_selection_device_id) = 0
      when 'domain' then domain is not null
        and num_nonnulls(category_id, platform_id, app_identifier, ios_selection_ref, ios_selection_device_id) = 0
      when 'app' then platform_id is not null and app_identifier is not null
        and num_nonnulls(category_id, domain, ios_selection_ref, ios_selection_device_id) = 0
      when 'ios_selection' then ios_selection_ref is not null and ios_selection_device_id is not null
        and num_nonnulls(category_id, domain, platform_id, app_identifier) = 0
      else false
    end),
  constraint rule_targets_domain_chk check (domain is null or private.is_valid_domain(domain))
);
create unique index rule_targets_category_uq on public.rule_targets (rule_id, category_id)
  where target_type = 'category';
create unique index rule_targets_domain_uq on public.rule_targets (rule_id, domain)
  where target_type = 'domain';
create unique index rule_targets_app_uq on public.rule_targets (rule_id, platform_id, app_identifier)
  where target_type = 'app';
create unique index rule_targets_ios_uq on public.rule_targets (rule_id, ios_selection_device_id, ios_selection_ref)
  where target_type = 'ios_selection';
create index rule_targets_rule_idx       on public.rule_targets (rule_id);
create index rule_targets_category_idx   on public.rule_targets (category_id) where category_id is not null;
create index rule_targets_platform_idx   on public.rule_targets (platform_id) where platform_id is not null;
create index rule_targets_ios_device_idx on public.rule_targets (ios_selection_device_id)
  where ios_selection_device_id is not null;

-- A device is eligible when it is active and in the same scope as the rule. The share
-- lock stops a concurrent scope change or revocation from slipping past the check.
create function private.assert_device_eligible(p_rule_id uuid, p_device_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare d public.devices%rowtype; r public.blocking_rules%rowtype;
begin
  select * into d from public.devices where id = p_device_id for share;
  select * into r from public.blocking_rules where id = p_rule_id;
  if d.id is null or r.id is null or d.status <> 'active'
     or not coalesce(
          (r.user_id is not null and d.user_id = r.user_id and d.family_id is null)
          or (r.family_id is not null and d.family_id = r.family_id), false) then
    raise exception 'device is not eligible for this rule' using errcode = '23514';
  end if;
end $$;

create function private.guard_blocking_rule() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.user_id is distinct from old.user_id or new.family_id is distinct from old.family_id then
    raise exception 'rule scope is immutable' using errcode = '23514';
  end if;
  if new.name is distinct from old.name or new.is_enabled is distinct from old.is_enabled then
    new.revision := old.revision + 1;
  end if;
  return new;
end $$;

create function private.guard_rule_target() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and new.rule_id <> old.rule_id then
    raise exception 'a target cannot move to another rule' using errcode = '23514';
  end if;
  if new.target_type = 'app' and not private.is_valid_app_identifier(
       (select code from public.platforms where id = new.platform_id), new.app_identifier) then
    raise exception 'unsupported platform or invalid app identifier' using errcode = '23514';
  elsif new.target_type = 'category' and not exists (
       select 1 from public.blocking_categories where id = new.category_id and is_active) then
    raise exception 'category is not available' using errcode = '23514';
  elsif new.target_type = 'ios_selection' then
    perform private.assert_device_eligible(new.rule_id, new.ios_selection_device_id);
    if not exists (select 1 from public.devices d join public.platforms p on p.id = d.platform_id
                   where d.id = new.ios_selection_device_id and p.code = 'ios') then
      raise exception 'iOS selections need an iOS device' using errcode = '23514';
    end if;
  end if;
  return new;
end $$;

-- Bumps the rule revision. The owner check skips rules that are about to be removed
-- by the same account or family deletion cascade.
create function private.touch_rule(p_rule_id uuid) returns void
language sql security definer set search_path = '' as $$
  update public.blocking_rules r set revision = r.revision + 1
   where r.id = p_rule_id
     and (r.user_id is null or exists (select 1 from public.profiles p where p.id = r.user_id))
     and (r.family_id is null or exists (select 1 from public.families f where f.id = r.family_id));
$$;

create function private.capture_rule_change() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform private.on_policy_change(tg_table_name, tg_op,
    case when tg_op = 'DELETE' then old.id else new.id end, null, null);
  return null;
end $$;

create function private.capture_target_change() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_rule uuid; v_device uuid;
begin
  if tg_op = 'DELETE' then
    v_rule := old.rule_id; v_device := old.ios_selection_device_id;
  else
    v_rule := new.rule_id; v_device := new.ios_selection_device_id;
  end if;
  perform private.touch_rule(v_rule);
  perform private.on_policy_change(tg_table_name, tg_op, v_rule, v_device, null);
  return null;
end $$;

create function private.capture_category_change() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_row jsonb := to_jsonb(case when tg_op = 'DELETE' then old else new end);
begin
  perform private.on_policy_change(tg_table_name, tg_op, null, null,
    coalesce(v_row ->> 'category_id', v_row ->> 'id')::uuid);
  return null;
end $$;

create trigger blocking_rules_guard before update on public.blocking_rules
  for each row execute function private.guard_blocking_rule();
create trigger blocking_rules_set_updated_at before update on public.blocking_rules
  for each row execute function private.set_updated_at();
create trigger blocking_rules_capture_insert_delete after insert or delete on public.blocking_rules
  for each row execute function private.capture_rule_change();
create trigger blocking_rules_capture_update after update on public.blocking_rules
  for each row when (old.name is distinct from new.name or old.is_enabled is distinct from new.is_enabled)
  execute function private.capture_rule_change();

create trigger rule_targets_guard before insert or update on public.rule_targets
  for each row execute function private.guard_rule_target();
create trigger rule_targets_set_updated_at before update on public.rule_targets
  for each row execute function private.set_updated_at();
create trigger rule_targets_capture after insert or update or delete on public.rule_targets
  for each row execute function private.capture_target_change();

create trigger category_entries_capture after insert or update or delete on public.category_entries
  for each row execute function private.capture_category_change();
create trigger blocking_categories_capture after update of is_active on public.blocking_categories
  for each row when (old.is_active is distinct from new.is_active)
  execute function private.capture_category_change();

-- RLS is enabled here; grants and policies are in 0012 (no access until then).
alter table public.blocking_rules enable row level security;
alter table public.rule_targets enable row level security;
revoke all on public.blocking_rules, public.rule_targets from public, anon, authenticated;

do $$
declare f text;
begin
  foreach f in array array[
    'private.on_policy_change(text,text,uuid,uuid,uuid)',
    'private.assert_device_eligible(uuid,uuid)',
    'private.guard_blocking_rule()',
    'private.guard_rule_target()',
    'private.touch_rule(uuid)',
    'private.capture_rule_change()',
    'private.capture_target_change()',
    'private.capture_category_change()'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
  end loop;
end $$;

commit;

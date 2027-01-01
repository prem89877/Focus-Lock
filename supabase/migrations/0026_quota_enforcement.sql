-- Purpose: transactional quota enforcement and deterministic over-quota status.
-- Enforced by triggers, so functions and direct server writes are both checked.
-- Only additions are blocked. Nothing existing is deleted, disabled or detached.
-- Quota errors use SQLSTATE FL001.
begin;

-- Locks the scope row, then counts. The count is a new READ COMMITTED snapshot taken
-- after the lock, so concurrent additions to one scope are serialised.
create function private.lock_quota_scope(p_user_id uuid, p_family_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if current_setting('transaction_isolation') = 'repeatable read' then
    raise exception 'use read committed or serializable for quota-checked writes'
      using errcode = '0A000';
  end if;
  if p_family_id is null then
    perform 1 from public.profiles where id = p_user_id for no key update;
  else
    perform 1 from public.families where id = p_family_id for no key update;
  end if;
end $$;

create function private.quota_usage(p_resource text, p_user_id uuid, p_family_id uuid) returns integer
language sql stable security definer set search_path = '' as $$
  select (case p_resource
    when 'personal_devices' then (select count(*) from public.devices
      where user_id = p_user_id and family_id is null and status = 'active')
    when 'personal_rules' then (select count(*) from public.blocking_rules where user_id = p_user_id)
    when 'family_members' then (select count(*) from public.family_memberships
      where family_id = p_family_id and status = 'active')
    when 'family_devices' then (select count(*) from public.devices
      where family_id = p_family_id and status = 'active')
    when 'family_rules' then (select count(*) from public.blocking_rules where family_id = p_family_id)
  end)::integer;
$$;

-- limit null = unlimited. entitled = false means a family without a running Family plan.
create function private.quota_limit(p_resource text, p_user_id uuid, p_family_id uuid,
  out entitled boolean, out max_allowed integer, out plan_code text)
language plpgsql stable security definer set search_path = '' as $$
declare p public.subscription_plans;
begin
  p := private.effective_plan(p_user_id, p_family_id);
  entitled := p.id is not null;
  plan_code := p.code;
  max_allowed := case when p.id is null then 0 else case p_resource
    when 'personal_devices' then p.max_personal_devices
    when 'personal_rules' then p.max_personal_rules
    when 'family_members' then p.max_family_members
    when 'family_devices' then p.max_family_devices
    when 'family_rules' then p.max_family_rules end end;
end $$;

create function private.assert_quota(p_resource text, p_user_id uuid, p_family_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare q record;
begin
  perform private.lock_quota_scope(p_user_id, p_family_id);
  select * into q from private.quota_limit(p_resource, p_user_id, p_family_id);
  if not q.entitled then
    raise exception 'an active Family plan is required' using errcode = 'FL001', detail = p_resource;
  end if;
  if q.max_allowed is not null
     and private.quota_usage(p_resource, p_user_id, p_family_id) >= q.max_allowed then
    raise exception 'quota exceeded: % (limit %)', p_resource, q.max_allowed
      using errcode = 'FL001', detail = p_resource;
  end if;
end $$;

create function private.enforce_device_quota() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.status <> 'active' then return new; end if;
  if new.family_id is not null then
    if tg_op = 'INSERT' or new.family_id is distinct from old.family_id then
      perform private.assert_quota('family_devices', null, new.family_id);
    end if;
  elsif tg_op = 'INSERT' then
    -- Detaching a family device back to personal scope is never blocked.
    perform private.assert_quota('personal_devices', new.user_id, null);
  end if;
  return new;
end $$;

create function private.enforce_rule_quota() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.family_id is null then
    perform private.assert_quota('personal_rules', new.user_id, null);
  else
    perform private.assert_quota('family_rules', null, new.family_id);
  end if;
  return new;
end $$;

create function private.enforce_membership_quota() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.status <> 'active'
     or (tg_op = 'UPDATE' and old.status = 'active' and new.family_id = old.family_id) then
    return new;
  end if;
  -- The first owner membership of a new family needs no plan (the plan belongs to the family).
  if new.role = 'owner' and not exists (
       select 1 from public.family_memberships where family_id = new.family_id) then
    return new;
  end if;
  perform private.assert_quota('family_members', null, new.family_id);
  return new;
end $$;

-- Pending invitations do not count; acceptance is checked again by the membership trigger.
create function private.enforce_invitation_quota() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform private.assert_quota('family_members', null, new.family_id);
  return new;
end $$;

create trigger devices_quota before insert or update of family_id on public.devices
  for each row execute function private.enforce_device_quota();
create trigger blocking_rules_quota before insert on public.blocking_rules
  for each row execute function private.enforce_rule_quota();
create trigger family_memberships_quota before insert or update of status, family_id
  on public.family_memberships
  for each row execute function private.enforce_membership_quota();
create trigger family_invitations_quota before insert on public.family_invitations
  for each row execute function private.enforce_invitation_quota();

-- Deterministic state per resource:
--   over_quota = used > limit (existing rows stay and keep working)
--   can_add    = entitled and used < limit (or unlimited)
create function public.get_quota_status(p_family_id uuid default null)
returns table (resource text, plan_code text, used integer, max_allowed integer,
               over_quota boolean, can_add boolean)
language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := private.require_user(); v_owner uuid;
begin
  if p_family_id is not null and not private.is_family_member(p_family_id) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  v_owner := case when p_family_id is null then v_uid end;
  return query
    select x.res, q.plan_code, u.n, q.max_allowed,
           coalesce(u.n > q.max_allowed, false),
           q.entitled and coalesce(u.n < q.max_allowed, true)
      from unnest(case when p_family_id is null
             then array['personal_devices','personal_rules']
             else array['family_members','family_devices','family_rules'] end) as x(res)
      cross join lateral private.quota_limit(x.res, v_owner, p_family_id) q
      cross join lateral (select private.quota_usage(x.res, v_owner, p_family_id) as n) u;
end $$;

do $$
declare f text;
begin
  foreach f in array array[
    'private.lock_quota_scope(uuid,uuid)',
    'private.quota_usage(text,uuid,uuid)',
    'private.quota_limit(text,uuid,uuid)',
    'private.assert_quota(text,uuid,uuid)',
    'private.enforce_device_quota()',
    'private.enforce_rule_quota()',
    'private.enforce_membership_quota()',
    'private.enforce_invitation_quota()',
    'public.get_quota_status(uuid)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
  end loop;
end $$;
grant execute on function public.get_quota_status(uuid) to authenticated;

commit;

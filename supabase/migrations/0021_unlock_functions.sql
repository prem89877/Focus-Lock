-- Purpose: the only client write path for unlock policy and unlock requests, automatic
-- ending of requests, and unlock windows in the policy build input. All timing is server time.
begin;

create function private.is_unlock_partner(r public.unlock_requests) returns boolean
language sql stable security definer set search_path = '' as $$
  select r.approval_type = 'partner'
    and exists (select 1 from public.accountability_partners a
                 where a.id = r.partnership_id and a.status = 'active'
                   and a.user_id = r.requester_id and a.partner_user_id = auth.uid())
    and (r.family_id is null or private.has_family_role(r.family_id, array['owner','admin']));
$$;

-- May approve or reject. Never true for the requester.
create function private.can_decide_unlock(r public.unlock_requests) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(auth.uid() <> r.requester_id
    and (private.is_unlock_partner(r)
         or (r.approval_type = 'family'
             and private.has_family_role(r.family_id, array['owner','admin']))), false);
$$;

-- May see and revoke: the assigned partner, or a manager of the rule's family.
create function private.can_oversee_unlock(r public.unlock_requests) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(auth.uid() <> r.requester_id
    and (private.is_unlock_partner(r)
         or (r.family_id is not null
             and private.has_family_role(r.family_id, array['owner','admin']))), false);
$$;

-- Same lock order as rule writes: family (or profile) first.
create function private.lock_unlock_scope(p_family_id uuid, p_user_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_family_id is null then
    perform 1 from public.profiles where id = p_user_id for no key update;
  else
    perform 1 from public.families where id = p_family_id for update;
  end if;
end $$;

-- Null filters mean "all".
create function private.expire_unlock_requests(
  p_rule_id uuid default null, p_device_id uuid default null,
  p_requester_id uuid default null, p_limit integer default 1000
) returns integer
language plpgsql security definer set search_path = '' as $$
declare v_count integer;
begin
  update public.unlock_requests u set status = 'expired', closed_at = now()
   where u.id in (
     select r.id from public.unlock_requests r
      where (p_rule_id is null or r.rule_id = p_rule_id)
        and (p_device_id is null or r.device_id = p_device_id)
        and (p_requester_id is null or r.requester_id = p_requester_id)
        and ((r.status = 'approved' and r.unlock_expires_at <= now())
          or (r.status in ('pending','cooling_down') and r.decision_deadline <= now()))
      order by r.id limit p_limit
      for update skip locked);
  get diagnostics v_count = row_count;
  return v_count;
end $$;

-- For a scheduled trusted server call (every minute or so).
create function public.advance_unlock_requests(p_limit integer default 500) returns integer
language plpgsql security definer set search_path = '' as $$
begin
  if p_limit is null or p_limit not between 1 and 10000 then
    raise exception 'invalid limit' using errcode = '22023';
  end if;
  return private.expire_unlock_requests(p_limit => p_limit);
end $$;

-- Rule manager only. A running timed lock cannot be changed or shortened.
create function public.set_rule_unlock_policy(
  p_rule_id uuid, p_mode text, p_lock_minutes integer default null,
  p_window_minutes integer default null
) returns void
language plpgsql security definer set search_path = '' as $$
declare v_rule public.blocking_rules := private.authorize_rule(p_rule_id);
begin
  perform private.lock_rule(p_rule_id);
  select * into v_rule from public.blocking_rules where id = p_rule_id;
  if p_mode is null or p_mode not in ('flexible','timed','cooldown','accountability')
     or (p_mode = 'timed' and (p_lock_minutes is null or p_lock_minutes not between 1 and 43200))
     or (p_mode <> 'timed' and p_lock_minutes is not null)
     or (p_window_minutes is not null and p_window_minutes not between 1 and 1440) then
    raise exception 'invalid unlock policy' using errcode = '22023';
  end if;
  if v_rule.locked_until > now() then
    raise exception 'rule is locked until %', v_rule.locked_until using errcode = '55000';
  end if;
  update public.blocking_rules
     set unlock_mode = p_mode,
         unlock_window_minutes = coalesce(p_window_minutes, unlock_window_minutes),
         locked_until = case when p_mode = 'timed' then now() + make_interval(mins => p_lock_minutes) end,
         revision = revision + 1
   where id = p_rule_id;
  perform private.on_policy_change('blocking_rules', 'UPDATE', p_rule_id, null, null);
  perform private.record_audit_event('rule.unlock_policy_changed', 'blocking_rule', p_rule_id,
    v_rule.family_id, jsonb_build_object('mode', p_mode));
end $$;

create function public.create_unlock_request(
  p_rule_id uuid, p_device_id uuid, p_request_type text default 'standard',
  p_reason_code text default 'other', p_partnership_id uuid default null
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_user();
  v_rule public.blocking_rules%rowtype;
  v_mode text; v_approval text := 'none'; v_status text := 'approved';
  v_partner uuid; v_partners integer; v_window integer;
  v_available timestamptz; v_deadline timestamptz; v_day date; v_id uuid;
begin
  if p_request_type is null or p_request_type not in ('standard','emergency')
     or p_reason_code is null then
    raise exception 'invalid request' using errcode = '22023';
  end if;
  select * into v_rule from public.blocking_rules where id = p_rule_id;
  perform private.lock_unlock_scope(v_rule.family_id, v_uid);
  perform 1 from public.devices
    where id = p_device_id and user_id = v_uid and status = 'active' for share;
  if not found then raise exception 'not allowed' using errcode = '42501'; end if;
  select * into v_rule from public.blocking_rules where id = p_rule_id for share;
  if v_rule.id is null
     or (v_rule.family_id is null and v_rule.user_id <> v_uid)
     or (v_rule.family_id is not null and not private.is_family_member(v_rule.family_id))
     or not exists (select 1 from public.rule_device_assignments
                     where rule_id = p_rule_id and device_id = p_device_id) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if not v_rule.is_enabled then
    raise exception 'rule is not enabled' using errcode = '22023';
  end if;

  perform private.expire_unlock_requests(p_rule_id, p_device_id);
  perform private.expire_unlock_requests(p_requester_id => v_uid);
  if exists (select 1 from public.unlock_requests
              where rule_id = p_rule_id and device_id = p_device_id
                and status in ('pending','cooling_down','approved')) then
    raise exception 'an unlock request is already open' using errcode = '23505';
  end if;

  v_window := v_rule.unlock_window_minutes;
  if p_request_type = 'emergency' then
    v_mode := 'emergency';
    v_window := 15;
    v_day := (now() at time zone 'UTC')::date;
    if exists (select 1 from public.unlock_requests
                where requester_id = v_uid and request_type = 'emergency' and emergency_day = v_day
                  and (approved_at is not null or status in ('pending','approved'))) then
      raise exception 'daily emergency unlock already used' using errcode = '23514';
    end if;
    if v_rule.family_id is not null
       and not private.has_family_role(v_rule.family_id, array['owner','admin']) then
      v_approval := 'family';
      v_status := 'pending';
    end if;
  else
    v_mode := v_rule.unlock_mode;
    if v_mode = 'timed' and v_rule.locked_until > now() then
      raise exception 'rule is locked until %', v_rule.locked_until using errcode = '55000';
    elsif v_mode = 'cooldown' then
      v_status := 'cooling_down';
      v_available := now() + interval '30 minutes';
      v_deadline := v_available + interval '24 hours';
    elsif v_mode = 'accountability' then
      select count(*), (array_agg(a.id))[1] into v_partners, v_partner
        from public.accountability_partners a
       where a.user_id = v_uid and a.status = 'active'
         and (p_partnership_id is null or a.id = p_partnership_id)
         and (v_rule.family_id is null or exists (
               select 1 from public.family_memberships m
                where m.family_id = v_rule.family_id and m.user_id = a.partner_user_id
                  and m.status = 'active' and m.role in ('owner','admin')));
      if v_partners <> 1 then
        raise exception 'choose one active, authorised accountability partner' using errcode = '22023';
      end if;
      v_approval := 'partner';
      v_status := 'pending';
    end if;
  end if;
  if v_status = 'pending' then v_deadline := now() + interval '24 hours'; end if;

  insert into public.unlock_requests
    (requester_id, rule_id, device_id, family_id, request_type, mode, approval_type,
     partnership_id, status, reason_code, window_minutes, emergency_day, available_at,
     decision_deadline, approved_at, unlock_expires_at)
  values
    (v_uid, p_rule_id, p_device_id, v_rule.family_id, p_request_type, v_mode, v_approval,
     v_partner, v_status, p_reason_code, v_window, v_day, v_available, v_deadline,
     case when v_status = 'approved' then now() end,
     case when v_status = 'approved' then now() + make_interval(mins => v_window) end)
  returning id into v_id;
  return v_id;
end $$;

-- Locks scope then request. Unknown ids and unauthorised callers look the same.
create function private.lock_unlock_request(p_request_id uuid) returns public.unlock_requests
language plpgsql security definer set search_path = '' as $$
declare r public.unlock_requests%rowtype;
begin
  select * into r from public.unlock_requests where id = p_request_id;
  if r.id is null then raise exception 'not allowed' using errcode = '42501'; end if;
  perform private.lock_unlock_scope(r.family_id, r.requester_id);
  select * into r from public.unlock_requests where id = p_request_id for update;
  return r;
end $$;

-- Returns the resulting status. A late decision records and returns 'expired'.
create function public.decide_unlock_request(
  p_request_id uuid, p_approve boolean, p_reason_code text default null
) returns text
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_user(); r public.unlock_requests; v_status text;
begin
  r := private.lock_unlock_request(p_request_id);
  if not private.can_decide_unlock(r) then raise exception 'not allowed' using errcode = '42501'; end if;
  if p_approve is null then raise exception 'invalid decision' using errcode = '22023'; end if;
  if r.status <> 'pending' then raise exception 'request is not pending' using errcode = '22023'; end if;
  if r.decision_deadline <= now() then
    update public.unlock_requests set status = 'expired', closed_at = now() where id = r.id;
    return 'expired';
  end if;
  v_status := case when p_approve then 'approved' else 'rejected' end;
  perform set_config('focuslock.reason', coalesce(p_reason_code, ''), true);
  update public.unlock_requests
     set status = v_status,
         approved_at = case when p_approve then now() end,
         unlock_expires_at = case when p_approve then now() + make_interval(mins => window_minutes) end,
         -- An emergency counts against the day it is actually granted.
         emergency_day = case when p_approve and request_type = 'emergency'
                              then (now() at time zone 'UTC')::date else emergency_day end,
         closed_at = case when p_approve then null else now() end
   where id = r.id;
  perform set_config('focuslock.reason', '', true);
  return v_status;
end $$;

create function public.complete_unlock_cooldown(p_request_id uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_user(); r public.unlock_requests;
begin
  r := private.lock_unlock_request(p_request_id);
  if r.requester_id <> v_uid then raise exception 'not allowed' using errcode = '42501'; end if;
  if r.status <> 'cooling_down' then
    raise exception 'request is not cooling down' using errcode = '22023';
  end if;
  if r.decision_deadline <= now() then
    update public.unlock_requests set status = 'expired', closed_at = now() where id = r.id;
    return 'expired';
  end if;
  if now() < r.available_at then
    raise exception 'cooldown ends at %', r.available_at using errcode = '55000';
  end if;
  update public.unlock_requests
     set status = 'approved', approved_at = now(),
         unlock_expires_at = now() + make_interval(mins => window_minutes)
   where id = r.id;
  return 'approved';
end $$;

create function public.cancel_unlock_request(p_request_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_user(); r public.unlock_requests;
begin
  r := private.lock_unlock_request(p_request_id);
  if r.requester_id <> v_uid then raise exception 'not allowed' using errcode = '42501'; end if;
  if r.status not in ('pending','cooling_down') then
    raise exception 'only an open request can be cancelled' using errcode = '22023';
  end if;
  update public.unlock_requests set status = 'cancelled', closed_at = now() where id = r.id;
end $$;

-- Ends a granted unlock early (requester or overseer), or stops a cooldown (overseer).
create function public.revoke_unlock(p_request_id uuid, p_reason_code text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_user(); r public.unlock_requests;
begin
  r := private.lock_unlock_request(p_request_id);
  if not (r.requester_id = v_uid or private.can_oversee_unlock(r)) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if not (r.status = 'approved' or (r.status = 'cooling_down' and r.requester_id <> v_uid)) then
    raise exception 'nothing to revoke' using errcode = '22023';
  end if;
  perform set_config('focuslock.reason', coalesce(p_reason_code, ''), true);
  update public.unlock_requests set status = 'revoked', closed_at = now() where id = r.id;
  perform set_config('focuslock.reason', '', true);
end $$;

-- Minimum information an approver needs. No email, device or activity details.
create function public.list_unlock_requests_for_approval()
returns table (request_id uuid, requester_name text, rule_name text, request_type text,
               status text, reason_code text, requested_at timestamptz,
               decision_deadline timestamptz, unlock_expires_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select r.id, p.display_name, b.name, r.request_type, r.status, r.reason_code,
         r.requested_at, r.decision_deadline, r.unlock_expires_at
    from public.unlock_requests r
    join public.profiles p on p.id = r.requester_id
    join public.blocking_rules b on b.id = r.rule_id
   where (r.status = 'pending' and r.decision_deadline > now() and private.can_decide_unlock(r))
      or (r.status = 'cooling_down' and r.decision_deadline > now() and private.can_oversee_unlock(r))
      or (r.status = 'approved' and r.unlock_expires_at > now() and private.can_oversee_unlock(r))
   order by r.requested_at;
$$;

-- p_approved_too false: only requests that have not been granted yet.
create function private.end_unlock_requests(
  p_rule_id uuid, p_device_id uuid, p_partnership_id uuid, p_approved_too boolean
) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.unlock_requests
     set status = case when status = 'approved' then 'revoked' else 'cancelled' end, closed_at = now()
   where (p_rule_id is null or rule_id = p_rule_id)
     and (p_device_id is null or device_id = p_device_id)
     and (p_partnership_id is null or partnership_id = p_partnership_id)
     and num_nonnulls(p_rule_id, p_device_id, p_partnership_id) > 0
     and (status in ('pending','cooling_down') or (p_approved_too and status = 'approved'));
end $$;

-- Covers rule deletion, device revocation, family leave and manual unassignment.
create function private.end_unlocks_on_unassign() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform private.end_unlock_requests(old.rule_id, old.device_id, null, true);
  return null;
end $$;

create function private.end_unlocks_on_rule_change() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform private.end_unlock_requests(new.id, null, null, true);
  return null;
end $$;

create function private.end_unlocks_on_partner_change() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform private.end_unlock_requests(null, null, old.id, false);
  return null;
end $$;

create trigger rule_device_assignments_end_unlocks after delete on public.rule_device_assignments
  for each row execute function private.end_unlocks_on_unassign();
create trigger blocking_rules_end_unlocks after update of is_enabled, unlock_mode on public.blocking_rules
  for each row when (old.unlock_mode is distinct from new.unlock_mode
                     or (old.is_enabled and not new.is_enabled))
  execute function private.end_unlocks_on_rule_change();
create trigger accountability_partners_end_unlocks_update
  after update of status on public.accountability_partners
  for each row when (old.status = 'active' and new.status <> 'active')
  execute function private.end_unlocks_on_partner_change();
create trigger accountability_partners_end_unlocks_delete after delete on public.accountability_partners
  for each row when (old.status = 'active')
  execute function private.end_unlocks_on_partner_change();

-- Same as 0016 plus "unlocks": the device lifts a rule only until expires_at.
create or replace function public.get_policy_build_input(p_job_id uuid, p_claim_token uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_device uuid; v_result jsonb;
begin
  select j.device_id into v_device from private.policy_generation_jobs j
   where j.id = p_job_id and j.claim_token = p_claim_token
     and j.status = 'processing' and j.lease_expires_at > now();
  if v_device is null then raise exception 'job is not claimed by you' using errcode = '42501'; end if;

  select jsonb_build_object(
    'schema_version', 1,
    'device_id', d.id,
    'platform', p.code,
    'scope', jsonb_build_object(
       'type', case when d.family_id is null then 'user' else 'family' end,
       'id', coalesce(d.family_id, d.user_id)),
    'rules', coalesce((
      select jsonb_agg(jsonb_build_object(
        'rule_id', r.id,
        'revision', r.revision,
        'domains', coalesce((
           select jsonb_agg(x.domain order by x.domain) from (
             select t.domain from public.rule_targets t
              where t.rule_id = r.id and t.target_type = 'domain'
             union
             select e.domain from public.rule_targets t
               join public.blocking_categories c on c.id = t.category_id and c.is_active
               join public.category_entries e on e.category_id = c.id and e.entry_type = 'domain'
              where t.rule_id = r.id) x), '[]'::jsonb),
        'apps', coalesce((
           select jsonb_agg(x.app_identifier order by x.app_identifier) from (
             select t.app_identifier from public.rule_targets t
              where t.rule_id = r.id and t.target_type = 'app' and t.platform_id = d.platform_id
             union
             select e.app_identifier from public.rule_targets t
               join public.blocking_categories c on c.id = t.category_id and c.is_active
               join public.category_entries e on e.category_id = c.id and e.entry_type = 'app'
                and e.platform_id = d.platform_id
              where t.rule_id = r.id) x), '[]'::jsonb),
        'ios_selections', coalesce((
           select jsonb_agg(t.ios_selection_ref order by t.ios_selection_ref) from public.rule_targets t
            where t.rule_id = r.id and t.ios_selection_device_id = d.id), '[]'::jsonb),
        'schedules', coalesce((
           select jsonb_agg(jsonb_build_object(
                    'days_of_week', s.days_of_week,
                    'start_time', to_char(s.start_time, 'HH24:MI:SS'),
                    'end_time', to_char(s.end_time, 'HH24:MI:SS'),
                    'timezone', s.timezone,
                    'overnight', s.is_overnight)
                  order by s.timezone, s.start_time, s.end_time, s.id)
             from public.rule_schedules s where s.rule_id = r.id), '[]'::jsonb)
      ) order by r.id)
        from public.rule_device_assignments a
        join public.blocking_rules r on r.id = a.rule_id
       where a.device_id = d.id and r.is_enabled
         and ((d.family_id is null and r.user_id = d.user_id) or r.family_id = d.family_id)
    ), '[]'::jsonb),
    'unlocks', coalesce((
      select jsonb_agg(jsonb_build_object(
               'rule_id', u.rule_id, 'request_id', u.id, 'expires_at', u.unlock_expires_at)
             order by u.rule_id)
        from public.unlock_requests u
        join public.rule_device_assignments a on a.rule_id = u.rule_id and a.device_id = u.device_id
       where u.device_id = d.id and u.status = 'approved' and u.unlock_expires_at > now()
    ), '[]'::jsonb),
    'expires_at', null)
    into v_result
    from public.devices d join public.platforms p on p.id = d.platform_id
   where d.id = v_device and d.status = 'active';
  return v_result;
end $$;

do $$
declare f text;
begin
  foreach f in array array[
    'private.is_unlock_partner(public.unlock_requests)',
    'private.can_decide_unlock(public.unlock_requests)',
    'private.can_oversee_unlock(public.unlock_requests)',
    'private.lock_unlock_scope(uuid,uuid)',
    'private.expire_unlock_requests(uuid,uuid,uuid,integer)',
    'private.lock_unlock_request(uuid)',
    'private.end_unlock_requests(uuid,uuid,uuid,boolean)',
    'private.end_unlocks_on_unassign()',
    'private.end_unlocks_on_rule_change()',
    'private.end_unlocks_on_partner_change()'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
  end loop;
  foreach f in array array[
    'public.set_rule_unlock_policy(uuid,text,integer,integer)',
    'public.create_unlock_request(uuid,uuid,text,text,uuid)',
    'public.decide_unlock_request(uuid,boolean,text)',
    'public.complete_unlock_cooldown(uuid)',
    'public.cancel_unlock_request(uuid)',
    'public.revoke_unlock(uuid,text)',
    'public.list_unlock_requests_for_approval()'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

revoke all on function public.advance_unlock_requests(integer) from public, anon, authenticated;
grant execute on function public.advance_unlock_requests(integer) to service_role;

commit;

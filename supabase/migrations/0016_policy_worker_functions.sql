-- Purpose: service_role-only job claim, build input, publish, retry and health functions.
begin;

-- A job that goes back to the queue while a newer one already waits is superseded.
create function private.release_policy_job(p_job_id uuid, p_error_code text) returns text
language plpgsql security definer set search_path = '' as $$
declare j private.policy_generation_jobs%rowtype; v_status text;
begin
  select * into j from private.policy_generation_jobs where id = p_job_id and status = 'processing' for update;
  if not found then return null; end if;
  v_status := case when j.attempts >= j.max_attempts then 'failed' else 'pending' end;
  begin
    update private.policy_generation_jobs
       set status = v_status, error_code = p_error_code, claim_token = null, lease_expires_at = null,
           completed_at = case when v_status = 'failed' then now() end,
           next_attempt_at = now() + least(interval '1 hour',
             interval '30 seconds' * power(2, least(greatest(j.attempts - 1, 0), 10)))
     where id = p_job_id;
  exception when unique_violation then
    v_status := 'superseded';
    update private.policy_generation_jobs
       set status = v_status, error_code = p_error_code, claim_token = null, lease_expires_at = null,
           completed_at = now()
     where id = p_job_id;
  end;
  if v_status = 'failed' then
    perform private.record_audit_event('policy.job_failed', 'device', j.device_id, null,
      jsonb_build_object('job_id', j.id, 'error_code', p_error_code), 'service');
  end if;
  return v_status;
end $$;

create function public.claim_policy_jobs(
  p_worker text, p_limit integer default 10, p_lease_seconds integer default 120
) returns table (job_id uuid, claim_token uuid, device_id uuid, attempts integer, source text)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare v_id uuid;
begin
  if p_worker is null or char_length(p_worker) not between 1 and 100
     or p_limit is null or p_limit not between 1 and 100
     or p_lease_seconds is null or p_lease_seconds not between 10 and 900 then
    raise exception 'invalid claim arguments' using errcode = '22023';
  end if;
  -- Stale-job handling: expired leases go back to the queue.
  for v_id in
    select j.id from private.policy_generation_jobs j
     where j.status = 'processing' and j.lease_expires_at < now() for update skip locked
  loop
    perform private.release_policy_job(v_id, 'lease_expired');
  end loop;

  return query
  with due as (
    select j.id from private.policy_generation_jobs j
     where j.status = 'pending' and j.next_attempt_at <= now()
       and not exists (select 1 from private.policy_generation_jobs p
                       where p.device_id = j.device_id and p.status = 'processing')
     order by j.next_attempt_at, j.created_at
     limit p_limit
     for update skip locked
  )
  update private.policy_generation_jobs j
     set status = 'processing', attempts = j.attempts + 1, claim_token = gen_random_uuid(),
         claimed_by = p_worker, claimed_at = now(),
         lease_expires_at = now() + make_interval(secs => p_lease_seconds)
    from due
   where j.id = due.id
  returning j.id, j.claim_token, j.device_id, j.attempts, j.source;
end $$;

-- Platform-neutral input for the compiler, read in one statement (one snapshot).
create function public.get_policy_build_input(p_job_id uuid, p_claim_token uuid) returns jsonb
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
    'expires_at', null)
    into v_result
    from public.devices d join public.platforms p on p.id = d.platform_id
   where d.id = v_device and d.status = 'active';
  return v_result;
end $$;

-- Publishes the compiled document. Safe to retry: a finished job returns the same policy,
-- and an unchanged document does not create a new version.
create function public.complete_policy_job(
  p_job_id uuid, p_claim_token uuid, p_document jsonb, p_compiler_version text
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  j private.policy_generation_jobs%rowtype; d public.devices%rowtype;
  cur public.enforcement_policies%rowtype;
  v_device uuid; v_type text; v_scope uuid; v_id uuid; v_version bigint;
begin
  -- Lock order: device first, then job (same order as revocation).
  select device_id into v_device from private.policy_generation_jobs where id = p_job_id;
  if v_device is null then raise exception 'job is not claimed by you' using errcode = '42501'; end if;
  select * into d from public.devices where id = v_device for no key update;
  select * into j from private.policy_generation_jobs where id = p_job_id for update;

  if j.status = 'succeeded' and j.claim_token = p_claim_token then return j.result_policy_id; end if;
  if j.claim_token is distinct from p_claim_token or j.status <> 'processing'
     or j.lease_expires_at <= now() then
    raise exception 'job is not claimed by you' using errcode = '42501';
  end if;

  v_type := case when d.family_id is null then 'user' else 'family' end;
  v_scope := coalesce(d.family_id, d.user_id);
  if p_document is null or jsonb_typeof(p_document) <> 'object'
     or p_document -> 'schema_version' is distinct from to_jsonb(1)
     or p_document ->> 'device_id' is distinct from d.id::text
     or jsonb_typeof(p_document -> 'rules') is distinct from 'array'
     or not p_document ? 'expires_at'
     or jsonb_typeof(p_document -> 'scope') is distinct from 'object' then
    raise exception 'invalid policy document' using errcode = '22023';
  end if;
  -- The device changed scope while compiling. A newer job already exists for it.
  if p_document #>> '{scope,type}' is distinct from v_type
     or p_document #>> '{scope,id}' is distinct from v_scope::text then
    update private.policy_generation_jobs
       set status = 'superseded', completed_at = now(), claim_token = null,
           lease_expires_at = null, error_code = 'scope_changed'
     where id = p_job_id;
    perform private.enqueue_policy_job(d.id, 'worker', 'SCOPE_CHANGED');
    return null;
  end if;

  select e.* into cur from public.device_sync_states s
    join public.enforcement_policies e on e.id = s.target_policy_id
   where s.device_id = d.id;

  if cur.id is not null and cur.scope_type = v_type and cur.scope_id = v_scope
     and cur.checksum = sha256(convert_to(p_document::text, 'UTF8')) then
    v_id := cur.id;
    update public.device_sync_states
       set status = case when applied_version = target_version then 'applied' else 'pending' end,
           stale_since = null
     where device_id = d.id and status in ('pending','stale');
  else
    select coalesce(max(version), 0) + 1 into v_version
      from public.enforcement_policies where device_id = d.id;
    insert into public.enforcement_policies
      (device_id, scope_type, scope_id, version, document, checksum, compiler_version, metadata)
    values (d.id, v_type, v_scope, v_version, p_document, ''::bytea, p_compiler_version,
            jsonb_build_object('job_id', j.id, 'source', j.source))
    returning id into v_id;
    insert into public.device_sync_states as s (device_id, target_policy_id, target_version, target_set_at)
    values (d.id, v_id, v_version, now())
    on conflict (device_id) do update
       set target_policy_id = excluded.target_policy_id, target_version = excluded.target_version,
           target_set_at = excluded.target_set_at, status = 'pending', error_code = null, stale_since = null;
    perform private.record_audit_event('policy.published', 'device', d.id, d.family_id,
      jsonb_build_object('version', v_version), 'service');
  end if;

  update private.policy_generation_jobs
     set status = 'succeeded', completed_at = now(), result_policy_id = v_id,
         lease_expires_at = null, error_code = null
   where id = p_job_id;
  return v_id;
end $$;

-- p_error_code is a short code only (no messages, stack traces or user data).
create function public.fail_policy_job(p_job_id uuid, p_claim_token uuid, p_error_code text) returns text
language plpgsql security definer set search_path = '' as $$
begin
  if p_error_code is null or p_error_code !~ '^[A-Za-z0-9_.:-]{1,64}$' then
    raise exception 'invalid error code' using errcode = '22023';
  end if;
  perform 1 from private.policy_generation_jobs
   where id = p_job_id and claim_token = p_claim_token and status = 'processing' for update;
  if not found then raise exception 'job is not claimed by you' using errcode = '42501'; end if;
  return private.release_policy_job(p_job_id, p_error_code);
end $$;

create function public.retry_failed_policy_job(p_job_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_device uuid;
begin
  select device_id into v_device from private.policy_generation_jobs
   where id = p_job_id and status = 'failed';
  if v_device is null then raise exception 'job is not failed' using errcode = '22023'; end if;
  perform private.enqueue_policy_job(v_device, 'worker', 'RETRY');
  update private.policy_generation_jobs set status = 'superseded' where id = p_job_id;
end $$;

create function public.get_policy_job_health()
returns table (status text, job_count bigint, oldest_created_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select j.status, count(*), min(j.created_at)
    from private.policy_generation_jobs j group by j.status order by j.status;
$$;

revoke all on function private.release_policy_job(uuid,text) from public, anon, authenticated;

do $$
declare f text;
begin
  foreach f in array array[
    'public.claim_policy_jobs(text,integer,integer)',
    'public.get_policy_build_input(uuid,uuid)',
    'public.complete_policy_job(uuid,uuid,jsonb,text)',
    'public.fail_policy_job(uuid,uuid,text)',
    'public.retry_failed_policy_job(uuid)',
    'public.get_policy_job_health()'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;

commit;

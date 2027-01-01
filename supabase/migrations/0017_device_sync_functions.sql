-- Purpose: policy retrieval, device status reports, recovery and staleness. service_role only:
-- the trusted server hashes the device secret and calls these on the device's behalf.
begin;

create function private.require_device(p_secret_hash bytea) returns public.devices
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; d public.devices%rowtype;
begin
  v_id := public.verify_device_credential(p_secret_hash);
  if v_id is null then raise exception 'device authentication failed' using errcode = '42501'; end if;
  select * into d from public.devices where id = v_id and status = 'active' for no key update;
  if not found then raise exception 'device authentication failed' using errcode = '42501'; end if;
  return d;
end $$;

-- Returns no row when no policy exists for the device's CURRENT scope yet; the client then
-- keeps its last valid policy. Delivery never changes applied_version.
create function public.fetch_device_policy(p_secret_hash bytea)
returns table (policy_id uuid, version bigint, schema_version integer, checksum_hex text,
               document_text text, generated_at timestamptz)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare d public.devices := private.require_device(p_secret_hash);
begin
  update public.device_sync_states s set last_delivered_at = now()
    from public.enforcement_policies e
   where s.device_id = d.id and e.id = s.target_policy_id
     and e.scope_type = case when d.family_id is null then 'user' else 'family' end
     and e.scope_id = coalesce(d.family_id, d.user_id);
  if not found then return; end if;
  return query
    select e.id, e.version, e.schema_version, encode(e.checksum, 'hex'), e.document::text, e.generated_at
      from public.device_sync_states s join public.enforcement_policies e on e.id = s.target_policy_id
     where s.device_id = d.id;
end $$;

-- p_sequence must be higher than every earlier report. p_checksum_hex proves which
-- document the device is talking about.
create function public.report_device_sync(
  p_secret_hash bytea, p_sequence bigint, p_version bigint, p_checksum_hex text,
  p_outcome text, p_error_code text default null
) returns text
language plpgsql security definer set search_path = '' as $$
declare
  d public.devices := private.require_device(p_secret_hash);
  s public.device_sync_states%rowtype; e public.enforcement_policies%rowtype; v_status text;
begin
  if p_sequence is null or p_version is null or p_outcome is null or p_outcome not in ('applied','failed')
     or (p_outcome = 'failed' and (p_error_code is null or p_error_code !~ '^[A-Za-z0-9_.:-]{1,64}$'))
     or (p_outcome = 'applied' and p_error_code is not null) then
    raise exception 'invalid report' using errcode = '22023';
  end if;
  select * into s from public.device_sync_states where device_id = d.id for update;
  if p_sequence <= s.report_sequence or p_version < s.applied_version then
    raise exception 'stale or out-of-order report' using errcode = '22023';
  end if;
  select * into e from public.enforcement_policies where device_id = d.id and version = p_version;
  if e.id is null or encode(e.checksum, 'hex') is distinct from lower(p_checksum_hex)
     or e.scope_type <> (case when d.family_id is null then 'user' else 'family' end)
     or e.scope_id <> coalesce(d.family_id, d.user_id) then
    raise exception 'unknown policy' using errcode = '22023';
  end if;

  if p_outcome = 'applied' then
    v_status := case when p_version = s.target_version then 'applied' else 'pending' end;
    update public.device_sync_states
       set applied_policy_id = e.id, applied_version = p_version, report_sequence = p_sequence,
           status = v_status, error_code = null, stale_since = null,
           last_report_at = now(), last_success_at = now()
     where device_id = d.id;
  else
    -- A failure of an older version does not hide a newer pending target.
    v_status := case when p_version = s.target_version then 'failed' else 'pending' end;
    update public.device_sync_states
       set report_sequence = p_sequence, status = v_status, error_code = p_error_code,
           last_report_at = now(), last_failure_at = now()
     where device_id = d.id;
  end if;
  return v_status;
end $$;

-- Recovery after reinstall or lost local storage. The server must first verify that the
-- signed-in user may manage the device.
create function public.reset_device_sync_state(p_device_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from public.devices where id = p_device_id and status = 'active' for no key update;
  if not found then raise exception 'device not active' using errcode = '22023'; end if;
  update public.device_sync_states
     set applied_policy_id = null, applied_version = 0, report_sequence = 0, status = 'pending',
         error_code = null, stale_since = null
   where device_id = p_device_id;
  perform private.record_audit_event('device.sync_reset', 'device', p_device_id, null, '{}'::jsonb, 'service');
end $$;

-- For a scheduled server call. Marks targets not confirmed within p_older_than.
create function public.mark_stale_device_syncs(p_older_than interval default interval '24 hours')
returns integer
language plpgsql security definer set search_path = '' as $$
declare v_count integer;
begin
  if p_older_than is null or p_older_than < interval '1 minute' then
    raise exception 'invalid interval' using errcode = '22023';
  end if;
  update public.device_sync_states
     set status = 'stale', stale_since = now()
   where status = 'pending' and target_version > applied_version and target_set_at < now() - p_older_than;
  get diagnostics v_count = row_count;
  return v_count;
end $$;

revoke all on function private.require_device(bytea) from public, anon, authenticated;

do $$
declare f text;
begin
  foreach f in array array[
    'public.fetch_device_policy(bytea)',
    'public.report_device_sync(bytea,bigint,bigint,text,text,text)',
    'public.reset_device_sync_state(uuid)',
    'public.mark_stale_device_syncs(interval)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;

commit;

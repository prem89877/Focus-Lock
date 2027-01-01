-- Purpose: device registration, family assignment, revocation, credential lifecycle.
begin;

create function public.register_device(p_platform_code text, p_name text, p_app_version text default null)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_user(); v_platform uuid; v_id uuid;
begin
  select id into v_platform from public.platforms where code = p_platform_code and is_active;
  if v_platform is null then raise exception 'unknown platform' using errcode = '22023'; end if;
  perform public.ensure_my_profile();
  insert into public.devices (user_id, platform_id, name, app_version)
  values (v_uid, v_platform, btrim(p_name), p_app_version) returning id into v_id;
  perform private.record_audit_event('device.registered', 'device', v_id, null,
    jsonb_build_object('platform', p_platform_code));
  return v_id;
end $$;

-- The device's user consents. Owner/admin: assigned at once. Member: pending approval.
create function public.request_device_family_assignment(p_device_id uuid, p_family_id uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare v_manager boolean; v_result text;
begin
  perform private.lock_family_as(p_family_id, array['owner','admin','member']);
  v_manager := private.has_family_role(p_family_id, array['owner','admin']);
  update public.devices
     set family_id = case when v_manager then p_family_id end,
         family_requested_id = case when v_manager then null else p_family_id end
   where id = p_device_id and user_id = auth.uid() and status = 'active' and family_id is null;
  if not found then raise exception 'not allowed' using errcode = '42501'; end if;
  v_result := case when v_manager then 'assigned' else 'pending' end;
  perform private.record_audit_event('device.family_' || v_result, 'device', p_device_id, p_family_id);
  return v_result;
end $$;

create function public.cancel_device_family_request(p_device_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_user();
  update public.devices set family_requested_id = null
   where id = p_device_id and user_id = auth.uid() and family_requested_id is not null;
  if not found then raise exception 'not allowed' using errcode = '42501'; end if;
  perform private.record_audit_event('device.family_request_cancelled', 'device', p_device_id);
end $$;

create function public.decide_device_family_request(p_device_id uuid, p_approve boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare v_family uuid;
begin
  if p_approve is null then raise exception 'decision required' using errcode = '22023'; end if;
  select family_requested_id into v_family from public.devices where id = p_device_id;
  perform private.lock_family_as(v_family, array['owner','admin']);
  update public.devices
     set family_id = case when p_approve then v_family end, family_requested_id = null
   where id = p_device_id and family_requested_id = v_family and status = 'active';
  if not found then raise exception 'request is not pending' using errcode = '22023'; end if;
  perform private.record_audit_event(
    case when p_approve then 'device.family_approved' else 'device.family_rejected' end,
    'device', p_device_id, v_family);
end $$;

create function public.unassign_family_device(p_device_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_family uuid;
begin
  select family_id into v_family from public.devices where id = p_device_id;
  perform private.lock_family_as(v_family, array['owner','admin']);
  update public.devices set family_id = null where id = p_device_id and family_id = v_family;
  perform private.record_audit_event('device.family_unassigned', 'device', p_device_id, v_family);
end $$;

-- Personal device: its user. Family device: owner/admin only.
create function public.revoke_device(p_device_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_user(); v_device public.devices%rowtype;
begin
  select * into v_device from public.devices where id = p_device_id for update;
  if v_device.id is null
     or (v_device.family_id is null and v_device.user_id <> v_uid)
     or (v_device.family_id is not null and not private.has_family_role(v_device.family_id, array['owner','admin'])) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  update public.devices set status = 'revoked', revoked_at = now(), family_requested_id = null
   where id = p_device_id and status = 'active';
end $$;

-- service_role only below. The server must verify the signed-in user may manage the
-- device BEFORE calling these. Pass SHA-256 of a random secret of at least 32 bytes.
-- Issuing also rotates: older credentials stay valid for a 5 minute overlap.
create function public.issue_device_credential(
  p_device_id uuid, p_secret_hash bytea, p_expires_at timestamptz default now() + interval '90 days'
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_prev uuid; v_id uuid;
begin
  perform 1 from public.devices where id = p_device_id and status = 'active' for update;
  if not found then raise exception 'device not active' using errcode = '22023'; end if;
  if p_expires_at is null or p_expires_at <= now() or p_expires_at > now() + interval '1 year' then
    raise exception 'invalid expiry' using errcode = '22023';
  end if;
  select id into v_prev from private.device_credentials
   where device_id = p_device_id and revoked_at is null order by created_at desc, expires_at desc limit 1;
  update private.device_credentials set expires_at = least(expires_at, now() + interval '5 minutes')
   where device_id = p_device_id and revoked_at is null;
  insert into private.device_credentials (device_id, secret_hash, rotated_from, expires_at)
  values (p_device_id, p_secret_hash, v_prev, p_expires_at) returning id into v_id;
  perform private.record_audit_event(
    case when v_prev is null then 'device.credential_issued' else 'device.credential_rotated' end,
    'device', p_device_id, null, '{}'::jsonb, 'service');
  return v_id;
end $$;

create function public.verify_device_credential(p_secret_hash bytea) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_device uuid;
begin
  update private.device_credentials c set last_used_at = now()
    from public.devices d
   where c.secret_hash = p_secret_hash and c.revoked_at is null and c.expires_at > now()
     and d.id = c.device_id and d.status = 'active'
  returning c.device_id into v_device;
  if v_device is not null then
    update public.devices set last_seen_at = now() where id = v_device;
  end if;
  return v_device;   -- null = rejected
end $$;

-- Compromised secret: kill all credentials immediately (no overlap).
create function public.revoke_device_credentials(p_device_id uuid, p_reason text default 'manual') returns integer
language plpgsql security definer set search_path = '' as $$
declare v_count integer;
begin
  update private.device_credentials set revoked_at = now(), revoked_reason = left(p_reason, 100)
   where device_id = p_device_id and revoked_at is null;
  get diagnostics v_count = row_count;
  perform private.record_audit_event('device.credentials_revoked', 'device', p_device_id,
    null, jsonb_build_object('count', v_count), 'service');
  return v_count;
end $$;

do $$
declare f text;
begin
  foreach f in array array[
    'public.register_device(text,text,text)',
    'public.request_device_family_assignment(uuid,uuid)',
    'public.cancel_device_family_request(uuid)',
    'public.decide_device_family_request(uuid,boolean)',
    'public.unassign_family_device(uuid)',
    'public.revoke_device(uuid)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
  foreach f in array array[
    'public.issue_device_credential(uuid,bytea,timestamptz)',
    'public.verify_device_credential(bytea)',
    'public.revoke_device_credentials(uuid,text)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;

commit;

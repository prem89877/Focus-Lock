-- Purpose: extend private.audit_events (same table) with indexes and missing event types, and
-- mirror the user-relevant subset into activity_logs. Earlier audit rows are not backfilled.
begin;

create index audit_events_type_idx on private.audit_events (event_type, occurred_at desc);
create index audit_events_occurred_idx on private.audit_events (occurred_at);
create index audit_events_correlation_idx on private.audit_events (correlation_id)
  where correlation_id is not null;

create function private.mirror_audit_to_activity() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_type text; v_code text := new.event_type; v_user uuid := new.actor_user_id;
  v_family uuid := new.family_id; v_device uuid; v_rule uuid;
begin
  v_type := case
    when new.event_type like 'rule.%' then 'rule_change'
    when new.event_type like 'unlock.%' then 'unlock'
    when new.event_type like 'device.credentials%'
      or new.event_type like 'accountability.%' then 'security'
    when new.event_type like 'device.sync%' or new.event_type like 'policy.%' then 'device_sync'
    when new.event_type like 'device.%' then 'device_registration'
  end;
  if v_type is null then return null; end if;

  if new.entity_type = 'unlock_request' then
    select r.requester_id, r.device_id, r.rule_id into v_user, v_device, v_rule
      from public.unlock_requests r where r.id = new.entity_id;
    if new.event_type = 'unlock.approved' and new.metadata ->> 'request_type' = 'emergency' then
      v_code := 'unlock.emergency_approved';
    end if;
  else
    if new.entity_type = 'device' then
      v_device := new.entity_id;
      select d.user_id, coalesce(new.family_id, d.family_id) into v_user, v_family
        from public.devices d where d.id = new.entity_id;
    elsif new.metadata ->> 'device_id' ~ '^[0-9a-f-]{36}$' then
      v_device := (new.metadata ->> 'device_id')::uuid;
    end if;
    if new.entity_type = 'blocking_rule' then
      v_rule := new.entity_id;
    elsif new.metadata ->> 'rule_id' ~ '^[0-9a-f-]{36}$' then
      v_rule := (new.metadata ->> 'rule_id')::uuid;
    end if;
  end if;

  -- Skips system events without a user and rows of accounts being deleted.
  insert into public.activity_logs (user_id, family_id, device_id, rule_id, event_type, event_code)
  select v_user, v_family, v_device, v_rule, v_type, v_code
   where exists (select 1 from public.profiles p where p.id = v_user);
  return null;
end $$;
create trigger audit_events_mirror_activity after insert on private.audit_events
  for each row execute function private.mirror_audit_to_activity();

-- Device status reports become device_sync activity.
create function private.capture_sync_activity() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.activity_logs (user_id, family_id, device_id, event_type, event_code)
  select d.user_id, d.family_id, d.id, 'device_sync', 'sync.' || new.status
    from public.devices d join public.profiles p on p.id = d.user_id
   where d.id = new.device_id;
  return null;
end $$;
create trigger device_sync_states_activity after update on public.device_sync_states
  for each row when (new.status in ('applied','failed')
    and (old.status is distinct from new.status or old.applied_version is distinct from new.applied_version))
  execute function private.capture_sync_activity();

-- Direct column updates that had no audit event. Names themselves are not recorded.
create function private.audit_rename() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_name = 'devices' then
    perform private.record_audit_event('device.renamed', 'device', new.id,
      (to_jsonb(new) ->> 'family_id')::uuid);
  else
    perform private.record_audit_event('family.renamed', 'family', new.id, new.id);
  end if;
  return null;
end $$;
create trigger devices_audit_rename after update of name on public.devices
  for each row when (old.name is distinct from new.name) execute function private.audit_rename();
create trigger families_audit_rename after update of name on public.families
  for each row when (old.name is distinct from new.name) execute function private.audit_rename();

revoke all on function private.mirror_audit_to_activity() from public, anon, authenticated;
revoke all on function private.capture_sync_activity() from public, anon, authenticated;
revoke all on function private.audit_rename() from public, anon, authenticated;

commit;

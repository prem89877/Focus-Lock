-- Purpose: append-only internal audit foundation. Later phases add event types only.
begin;

create table private.audit_events (
  id              uuid primary key default gen_random_uuid(),
  occurred_at     timestamptz not null default now(),
  actor_user_id   uuid,            -- no FK: history survives account deletion
  actor_type      text not null,
  event_type      text not null,
  entity_type     text not null,
  entity_id       uuid,
  family_id       uuid,            -- no FK, same reason
  correlation_id  uuid,
  idempotency_key text,
  metadata        jsonb not null default '{}'::jsonb,
  constraint audit_events_actor_type_chk check (actor_type in ('user','device','service','system')),
  constraint audit_events_event_type_chk check (char_length(event_type) between 1 and 100),
  constraint audit_events_metadata_chk check (jsonb_typeof(metadata) = 'object' and pg_column_size(metadata) <= 4096),
  constraint audit_events_idempotency_uq unique (idempotency_key)
);
create index audit_events_actor_idx  on private.audit_events (actor_user_id, occurred_at desc);
create index audit_events_family_idx on private.audit_events (family_id, occurred_at desc) where family_id is not null;
create index audit_events_entity_idx on private.audit_events (entity_type, entity_id);

alter table private.audit_events enable row level security;
revoke all on private.audit_events from public, anon, authenticated, service_role;
grant select on private.audit_events to service_role;

create function private.block_audit_mutation() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception 'audit_events is append-only' using errcode = '42501';
end $$;

create trigger audit_events_no_update_delete before update or delete on private.audit_events
  for each row execute function private.block_audit_mutation();
create trigger audit_events_no_truncate before truncate on private.audit_events
  for each statement execute function private.block_audit_mutation();

create function private.record_audit_event(
  p_event_type text,
  p_entity_type text,
  p_entity_id uuid,
  p_family_id uuid default null,
  p_metadata jsonb default '{}'::jsonb,
  p_actor_type text default null,
  p_idempotency_key text default null,
  p_correlation_id uuid default null
) returns void
language sql security definer set search_path = '' as $$
  insert into private.audit_events
    (actor_user_id, actor_type, event_type, entity_type, entity_id, family_id,
     metadata, idempotency_key, correlation_id)
  values
    (auth.uid(),
     coalesce(p_actor_type, case when auth.uid() is null then 'system' else 'user' end),
     p_event_type, p_entity_type, p_entity_id, p_family_id,
     coalesce(p_metadata, '{}'::jsonb), p_idempotency_key, p_correlation_id)
  on conflict (idempotency_key) do nothing;
$$;

revoke all on function private.block_audit_mutation() from public, anon, authenticated;
revoke all on function private.record_audit_event(text,text,uuid,uuid,jsonb,text,text,uuid) from public, anon, authenticated;
grant execute on function private.record_audit_event(text,text,uuid,uuid,jsonb,text,text,uuid) to service_role;

commit;

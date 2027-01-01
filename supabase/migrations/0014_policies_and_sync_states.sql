-- Purpose: immutable versioned per-device policy documents and device sync state.
begin;

-- scope_type/scope_id have no FK on purpose: a policy row is immutable, so a family or
-- profile change must never rewrite it. Rows go away only with their device.
create table public.enforcement_policies (
  id               uuid primary key default gen_random_uuid(),
  device_id        uuid not null constraint enforcement_policies_device_fk
                     references public.devices(id) on delete cascade,
  scope_type       text not null,
  scope_id         uuid not null,
  version          bigint not null,
  schema_version   integer not null default 1,
  document         jsonb not null,
  checksum         bytea not null,  -- SHA-256 of document::text, set by trigger
  compiler_version text not null,
  metadata         jsonb not null default '{}'::jsonb,
  generated_at     timestamptz not null default now(),
  constraint enforcement_policies_version_uq unique (device_id, version),
  constraint enforcement_policies_scope_chk check (scope_type in ('user','family')),
  constraint enforcement_policies_version_chk check (version >= 1),
  constraint enforcement_policies_schema_chk check (schema_version >= 1),
  constraint enforcement_policies_document_chk
    check (jsonb_typeof(document) = 'object' and octet_length(document::text) <= 1048576),
  constraint enforcement_policies_checksum_chk check (octet_length(checksum) = 32),
  constraint enforcement_policies_compiler_chk check (char_length(compiler_version) between 1 and 50),
  constraint enforcement_policies_metadata_chk
    check (jsonb_typeof(metadata) = 'object' and pg_column_size(metadata) <= 4096)
);
create index enforcement_policies_scope_idx on public.enforcement_policies (scope_type, scope_id);

create table public.device_sync_states (
  device_id         uuid primary key constraint device_sync_states_device_fk
                      references public.devices(id) on delete cascade,
  target_policy_id  uuid constraint device_sync_states_target_fk
                      references public.enforcement_policies(id) on delete cascade,
  target_version    bigint not null default 0,
  target_set_at     timestamptz,
  applied_policy_id uuid constraint device_sync_states_applied_fk
                      references public.enforcement_policies(id) on delete cascade,
  applied_version   bigint not null default 0,  -- written only from device reports
  report_sequence   bigint not null default 0,  -- device-side counter, strictly increasing
  status            text not null default 'pending',
  last_delivered_at timestamptz,
  last_report_at    timestamptz,
  last_success_at   timestamptz,
  last_failure_at   timestamptz,
  error_code        text,
  stale_since       timestamptz,
  revoked_at        timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  constraint device_sync_states_status_chk
    check (status in ('pending','applied','failed','stale','revoked')),
  constraint device_sync_states_versions_chk
    check (applied_version >= 0 and target_version >= applied_version),
  constraint device_sync_states_sequence_chk check (report_sequence >= 0),
  constraint device_sync_states_error_chk
    check (error_code is null or error_code ~ '^[A-Za-z0-9_.:-]{1,64}$'),
  constraint device_sync_states_revoked_chk check ((status = 'revoked') = (revoked_at is not null))
);
create index device_sync_states_target_idx on public.device_sync_states (target_policy_id);
create index device_sync_states_applied_idx on public.device_sync_states (applied_policy_id);
create index device_sync_states_status_idx on public.device_sync_states (status, target_set_at);

-- New versions must be exactly previous + 1. The checksum is always computed here.
create function private.guard_policy_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_last bigint;
begin
  perform 1 from public.devices where id = new.device_id for share;
  select coalesce(max(version), 0) into v_last
    from public.enforcement_policies where device_id = new.device_id;
  if new.version is distinct from v_last + 1 then
    raise exception 'policy version must be %', v_last + 1 using errcode = '23514';
  end if;
  new.checksum := sha256(convert_to(new.document::text, 'UTF8'));
  new.generated_at := now();
  return new;
end $$;

-- No updates by anyone. Delete only as a cascade after the device row is gone.
create function private.block_policy_mutation() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE' and not exists (select 1 from public.devices where id = old.device_id) then
    return old;
  end if;
  raise exception 'enforcement policies are immutable' using errcode = '42501';
end $$;

create trigger enforcement_policies_guard before insert on public.enforcement_policies
  for each row execute function private.guard_policy_insert();
create trigger enforcement_policies_immutable before update or delete on public.enforcement_policies
  for each row execute function private.block_policy_mutation();
create trigger enforcement_policies_no_truncate before truncate on public.enforcement_policies
  for each statement execute function private.block_policy_mutation();
create trigger device_sync_states_set_updated_at before update on public.device_sync_states
  for each row execute function private.set_updated_at();

alter table public.enforcement_policies enable row level security;
alter table public.device_sync_states enable row level security;

-- Writes happen only inside definer functions, so even service_role gets read only.
revoke all on public.enforcement_policies, public.device_sync_states
  from public, anon, authenticated, service_role;
grant select on public.enforcement_policies, public.device_sync_states to authenticated, service_role;

-- A personal-scope document is never visible to family admins.
create policy enforcement_policies_select on public.enforcement_policies for select to authenticated
  using (
    (scope_type = 'user' and scope_id = (select auth.uid()))
    or (scope_type = 'family'
        and (private.has_family_role(scope_id, array['owner','admin'])
             or (private.is_family_member(scope_id) and private.is_own_device(device_id))))
  );

-- Visible to whoever may see the device (devices has its own RLS).
create policy device_sync_states_select on public.device_sync_states for select to authenticated
  using (
    private.is_own_device(device_id)
    or exists (select 1 from public.devices d
               where d.id = device_sync_states.device_id and d.family_id is not null
                 and private.has_family_role(d.family_id, array['owner','admin']))
  );

revoke all on function private.guard_policy_insert() from public, anon, authenticated;
revoke all on function private.block_policy_mutation() from public, anon, authenticated;

commit;

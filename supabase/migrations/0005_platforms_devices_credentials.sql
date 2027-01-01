-- Purpose: platform lookup (seeded), devices, private device credentials, device invariants.
begin;

create table public.platforms (
  id         uuid primary key default gen_random_uuid(),
  code       text not null,
  name       text not null,
  kind       text not null,
  is_active  boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint platforms_code_uq unique (code),
  constraint platforms_code_chk check (code ~ '^[a-z][a-z0-9_]{1,31}$'),
  constraint platforms_kind_chk check (kind in ('mobile','desktop','browser_extension'))
);

insert into public.platforms (code, name, kind) values
  ('android','Android','mobile'),
  ('ios','iOS','mobile'),
  ('windows','Windows','desktop'),
  ('macos','macOS','desktop'),
  ('chrome','Chrome extension','browser_extension'),
  ('edge','Edge extension','browser_extension'),
  ('firefox','Firefox extension','browser_extension')
on conflict (code) do nothing;

create table public.devices (
  id                  uuid primary key default gen_random_uuid(),
  user_id             uuid not null constraint devices_user_fk references public.profiles(id) on delete cascade,
  platform_id         uuid not null constraint devices_platform_fk references public.platforms(id),
  family_id           uuid constraint devices_family_fk references public.families(id) on delete set null,
  family_requested_id uuid constraint devices_family_requested_fk references public.families(id) on delete set null,
  name                text not null,
  app_version         text,
  status              text not null default 'active',
  last_seen_at        timestamptz,
  revoked_at          timestamptz,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  constraint devices_name_chk check (char_length(btrim(name)) between 1 and 100),
  constraint devices_app_version_chk check (app_version is null or char_length(app_version) <= 50),
  constraint devices_status_chk check (status in ('active','revoked')),
  constraint devices_revoked_chk check ((status = 'revoked') = (revoked_at is not null)),
  constraint devices_one_family_state_chk check (family_id is null or family_requested_id is null)
);
create index devices_user_idx             on public.devices (user_id, status);
create index devices_platform_idx         on public.devices (platform_id);
create index devices_family_idx           on public.devices (family_id, status) where family_id is not null;
create index devices_family_requested_idx on public.devices (family_requested_id) where family_requested_id is not null;

create table private.device_credentials (
  id             uuid primary key default gen_random_uuid(),
  device_id      uuid not null constraint device_credentials_device_fk references public.devices(id) on delete cascade,
  secret_hash    bytea not null,
  rotated_from   uuid constraint device_credentials_rotated_from_fk references private.device_credentials(id) on delete set null,
  expires_at     timestamptz not null,
  last_used_at   timestamptz,
  revoked_at     timestamptz,
  revoked_reason text,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  constraint device_credentials_hash_uq unique (secret_hash),
  constraint device_credentials_hash_len_chk check (octet_length(secret_hash) = 32),
  constraint device_credentials_expiry_chk check (expires_at > created_at)
);
create index device_credentials_device_idx on private.device_credentials (device_id) where revoked_at is null;
create index device_credentials_rotated_idx on private.device_credentials (rotated_from);

alter table public.platforms enable row level security;
alter table public.devices enable row level security;
alter table private.device_credentials enable row level security;
revoke all on private.device_credentials from public, anon, authenticated, service_role;

create trigger platforms_set_updated_at before update on public.platforms
  for each row execute function private.set_updated_at();
create trigger devices_set_updated_at before update on public.devices
  for each row execute function private.set_updated_at();
create trigger device_credentials_set_updated_at before update on private.device_credentials
  for each row execute function private.set_updated_at();

create function private.guard_device() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_family uuid;
begin
  if tg_op = 'UPDATE' then
    if new.user_id <> old.user_id or new.platform_id <> old.platform_id then
      raise exception 'device owner and platform are immutable' using errcode = '23514';
    end if;
    if old.status = 'revoked' and new.status <> 'revoked' then
      raise exception 'a revoked device cannot be reactivated' using errcode = '23514';
    end if;
  end if;

  v_family := coalesce(new.family_id, new.family_requested_id);
  if v_family is not null
     and (tg_op = 'INSERT'
          or new.family_id is distinct from old.family_id
          or new.family_requested_id is distinct from old.family_requested_id)
     and not exists (select 1 from public.family_memberships m
                     join public.families f on f.id = m.family_id
                     where m.family_id = v_family and m.user_id = new.user_id
                       and m.status = 'active' and f.status = 'active') then
    raise exception 'device user is not an active member of that family' using errcode = '23514';
  end if;
  return new;
end $$;
create trigger devices_guard before insert or update on public.devices
  for each row execute function private.guard_device();

create function private.on_device_revoked() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update private.device_credentials
     set revoked_at = now(), revoked_reason = 'device_revoked'
   where device_id = new.id and revoked_at is null;
  perform private.record_audit_event('device.revoked', 'device', new.id, new.family_id);
  return null;
end $$;
create trigger devices_on_revoked after update of status on public.devices
  for each row when (old.status = 'active' and new.status = 'revoked')
  execute function private.on_device_revoked();

-- Leaving a family detaches the device (records kept; it returns to personal scope).
create function private.detach_devices_on_membership_end() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.devices
     set family_id           = nullif(family_id, old.family_id),
         family_requested_id = nullif(family_requested_id, old.family_id)
   where user_id = old.user_id
     and (family_id = old.family_id or family_requested_id = old.family_id);
  return null;
end $$;
create trigger family_memberships_detach_on_status after update of status on public.family_memberships
  for each row when (old.status = 'active' and new.status <> 'active')
  execute function private.detach_devices_on_membership_end();
create trigger family_memberships_detach_on_delete after delete on public.family_memberships
  for each row when (old.status = 'active')
  execute function private.detach_devices_on_membership_end();

revoke all on function private.guard_device() from public, anon, authenticated;
revoke all on function private.on_device_revoked() from public, anon, authenticated;
revoke all on function private.detach_devices_on_membership_end() from public, anon, authenticated;

commit;

-- Purpose: families, memberships, invitations and membership helpers.
begin;

create table public.families (
  id         uuid primary key default gen_random_uuid(),
  name       text not null,
  status     text not null default 'active',
  created_by uuid constraint families_created_by_fk references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint families_name_chk check (char_length(btrim(name)) between 1 and 100),
  constraint families_status_chk check (status in ('active','archived'))
);

create table public.family_memberships (
  id         uuid primary key default gen_random_uuid(),
  family_id  uuid not null constraint family_memberships_family_fk references public.families(id) on delete cascade,
  user_id    uuid not null constraint family_memberships_user_fk references public.profiles(id) on delete cascade,
  role       text not null,
  status     text not null default 'active',
  joined_at  timestamptz not null default now(),
  ended_at   timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint family_memberships_role_chk check (role in ('owner','admin','member')),
  constraint family_memberships_status_chk check (status in ('active','left','removed')),
  constraint family_memberships_ended_chk check ((status = 'active') = (ended_at is null))
);
create unique index family_memberships_active_uq on public.family_memberships (family_id, user_id) where status = 'active';
create unique index family_memberships_owner_uq  on public.family_memberships (family_id) where status = 'active' and role = 'owner';
create index family_memberships_user_idx   on public.family_memberships (user_id, status);
create index family_memberships_family_idx on public.family_memberships (family_id, status);

create table public.family_invitations (
  id            uuid primary key default gen_random_uuid(),
  family_id     uuid not null constraint family_invitations_family_fk references public.families(id) on delete cascade,
  invited_by    uuid constraint family_invitations_invited_by_fk references public.profiles(id) on delete set null,
  invited_email text,               -- optional: binds the token to one verified email
  role          text not null default 'member',
  token_hash    bytea not null,     -- SHA-256 of the raw token; raw token is never stored
  expires_at    timestamptz not null,
  accepted_at   timestamptz,
  accepted_by   uuid constraint family_invitations_accepted_by_fk references public.profiles(id) on delete set null,
  revoked_at    timestamptz,
  revoked_by    uuid constraint family_invitations_revoked_by_fk references public.profiles(id) on delete set null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  constraint family_invitations_role_chk check (role in ('admin','member')),
  constraint family_invitations_hash_uq unique (token_hash),
  constraint family_invitations_hash_len_chk check (octet_length(token_hash) = 32),
  constraint family_invitations_expiry_chk check (expires_at > created_at and expires_at <= created_at + interval '30 days'),
  constraint family_invitations_state_chk check (accepted_at is null or revoked_at is null)
);
create index family_invitations_family_idx      on public.family_invitations (family_id, expires_at);
create index family_invitations_invited_by_idx  on public.family_invitations (invited_by);
create index family_invitations_accepted_by_idx on public.family_invitations (accepted_by);
create index family_invitations_revoked_by_idx  on public.family_invitations (revoked_by);
create index families_created_by_idx            on public.families (created_by);

alter table public.families enable row level security;
alter table public.family_memberships enable row level security;
alter table public.family_invitations enable row level security;

create trigger families_set_updated_at before update on public.families
  for each row execute function private.set_updated_at();
create trigger family_memberships_set_updated_at before update on public.family_memberships
  for each row execute function private.set_updated_at();
create trigger family_invitations_set_updated_at before update on public.family_invitations
  for each row execute function private.set_updated_at();

-- Helpers answer only about the caller (auth.uid()).
create function private.has_family_role(p_family_id uuid, p_roles text[]) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.family_memberships m
    join public.families f on f.id = m.family_id
    where m.family_id = p_family_id and m.user_id = auth.uid()
      and m.status = 'active' and f.status = 'active' and m.role = any (p_roles));
$$;

create function private.is_family_member(p_family_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.has_family_role(p_family_id, array['owner','admin','member']);
$$;

-- An active family must always have exactly one active owner (unique index = at most one).
create function private.assert_family_has_owner() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_family uuid := old.family_id;
begin
  if exists (select 1 from public.families f where f.id = v_family and f.status = 'active')
     and not exists (select 1 from public.family_memberships m
                     where m.family_id = v_family and m.status = 'active' and m.role = 'owner') then
    raise exception 'active family needs an owner: transfer ownership or archive the family first'
      using errcode = '23514';
  end if;
  return null;
end $$;

create constraint trigger family_memberships_owner_required
  after update or delete on public.family_memberships
  deferrable initially deferred
  for each row execute function private.assert_family_has_owner();

revoke all on function private.has_family_role(uuid,text[]) from public, anon, authenticated;
revoke all on function private.is_family_member(uuid) from public, anon, authenticated;
revoke all on function private.assert_family_has_owner() from public, anon, authenticated;
grant execute on function private.has_family_role(uuid,text[]) to authenticated, service_role;
grant execute on function private.is_family_member(uuid) to authenticated, service_role;

commit;

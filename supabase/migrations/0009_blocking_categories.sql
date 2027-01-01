-- Purpose: system-managed blocking categories and their domain / app entries.
begin;

-- Lower-case host name only: no scheme, path, port, wildcard or IP address.
create function private.is_valid_domain(p_domain text) returns boolean
language sql immutable set search_path = '' as $$
  select coalesce(char_length(p_domain) <= 253
    and p_domain ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$', false);
$$;

-- Only platforms with a documented stable app identifier are accepted. iOS (opaque
-- Screen Time tokens) and browser extensions (no app blocking) are always rejected.
create function private.is_valid_app_identifier(p_platform_code text, p_identifier text) returns boolean
language sql immutable set search_path = '' as $$
  select coalesce(char_length(p_identifier) <= 255 and case p_platform_code
    when 'android' then p_identifier ~ '^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$'
    when 'macos'   then p_identifier ~ '^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$'
    -- windows (stored lower-case): executable file name, or a Store app AUMID
    when 'windows' then p_identifier ~ '^[^\\/:*?"<>|]+\.exe$'
                     or p_identifier ~ '^[a-z0-9.-]+_[a-z0-9]{13}![a-z0-9._-]+$'
    else false
  end, false);
$$;

create table public.blocking_categories (
  id          uuid primary key default gen_random_uuid(),
  code        text not null,
  name        text not null,
  description text,
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint blocking_categories_code_uq unique (code),
  constraint blocking_categories_code_chk check (code ~ '^[a-z][a-z0-9_]{1,31}$'),
  constraint blocking_categories_name_chk check (char_length(btrim(name)) between 1 and 100),
  constraint blocking_categories_description_chk check (description is null or char_length(description) <= 500)
);

create table public.category_entries (
  id             uuid primary key default gen_random_uuid(),
  category_id    uuid not null constraint category_entries_category_fk
                   references public.blocking_categories(id) on delete cascade,
  entry_type     text not null,
  domain         text,
  platform_id    uuid constraint category_entries_platform_fk references public.platforms(id),
  app_identifier text,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  constraint category_entries_type_chk check (entry_type in ('domain','app')),
  constraint category_entries_shape_chk check (
    (entry_type = 'domain' and domain is not null and platform_id is null and app_identifier is null)
    or (entry_type = 'app' and domain is null and platform_id is not null and app_identifier is not null)),
  constraint category_entries_domain_chk check (domain is null or private.is_valid_domain(domain))
);
create unique index category_entries_domain_uq on public.category_entries (category_id, domain)
  where entry_type = 'domain';
create unique index category_entries_app_uq on public.category_entries (category_id, platform_id, app_identifier)
  where entry_type = 'app';
create index category_entries_category_idx on public.category_entries (category_id);
create index category_entries_platform_idx on public.category_entries (platform_id);

create function private.guard_category_entry() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.entry_type = 'app' and not private.is_valid_app_identifier(
       (select code from public.platforms where id = new.platform_id), new.app_identifier) then
    raise exception 'unsupported platform or invalid app identifier' using errcode = '23514';
  end if;
  return new;
end $$;
create trigger category_entries_guard before insert or update on public.category_entries
  for each row execute function private.guard_category_entry();

create trigger blocking_categories_set_updated_at before update on public.blocking_categories
  for each row execute function private.set_updated_at();
create trigger category_entries_set_updated_at before update on public.category_entries
  for each row execute function private.set_updated_at();

alter table public.blocking_categories enable row level security;
alter table public.category_entries enable row level security;

revoke all on public.blocking_categories, public.category_entries from public, anon, authenticated;
grant all on public.blocking_categories, public.category_entries to service_role;
grant select on public.blocking_categories, public.category_entries to authenticated;

create policy blocking_categories_select_active on public.blocking_categories for select to authenticated
  using (is_active);
create policy category_entries_select_active on public.category_entries for select to authenticated
  using (exists (select 1 from public.blocking_categories c where c.id = category_id and c.is_active));

revoke all on function private.is_valid_domain(text) from public, anon, authenticated;
revoke all on function private.is_valid_app_identifier(text,text) from public, anon, authenticated;
revoke all on function private.guard_category_entry() from public, anon, authenticated;
-- CHECK constraints run with the writer's privileges.
grant execute on function private.is_valid_domain(text) to service_role;

commit;

-- Purpose: profiles linked to auth.users, safe provisioning (email/password, Google, future phone).
begin;

create table public.profiles (
  id           uuid primary key,
  email        text,              -- nullable; mirrored from auth.users only
  display_name text,
  timezone     text not null default 'UTC',
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  constraint profiles_auth_user_fk foreign key (id) references auth.users(id) on delete cascade,
  constraint profiles_display_name_chk check (display_name is null or char_length(display_name) between 1 and 100),
  constraint profiles_timezone_chk check (char_length(timezone) between 1 and 64)
);
alter table public.profiles enable row level security;
create trigger profiles_set_updated_at before update on public.profiles
  for each row execute function private.set_updated_at();

create function private.provision_profile(p_user_id uuid, p_email text, p_meta jsonb) returns void
language sql security definer set search_path = '' as $$
  insert into public.profiles (id, email, display_name)
  values (
    p_user_id,
    nullif(p_email, ''),
    nullif(left(btrim(coalesce(p_meta->>'full_name', p_meta->>'name', '')), 100), '')
  )
  on conflict (id) do nothing;
$$;

create function private.handle_new_auth_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  -- A profile failure must not block sign-up. ensure_my_profile() repairs it.
  begin
    perform private.provision_profile(new.id, new.email, new.raw_user_meta_data);
  exception when others then
    raise warning 'profile provisioning failed for %: %', new.id, sqlstate;
    begin
      perform private.record_audit_event('profile.provision_failed', 'profile', new.id,
        null, jsonb_build_object('sqlstate', sqlstate), 'system');
    exception when others then
      raise warning 'audit of provisioning failure also failed: %', sqlstate;
    end;
  end;
  return new;
end $$;

create function private.handle_auth_email_change() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.profiles set email = nullif(new.email, '') where id = new.id;
  return new;
end $$;

create trigger focuslock_on_auth_user_created after insert on auth.users
  for each row execute function private.handle_new_auth_user();
create trigger focuslock_on_auth_email_changed after update of email on auth.users
  for each row when (old.email is distinct from new.email)
  execute function private.handle_auth_email_change();

create function public.ensure_my_profile() returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'authentication required' using errcode = '42501';
  end if;
  perform private.provision_profile(u.id, u.email, u.raw_user_meta_data)
  from auth.users u where u.id = v_uid;
end $$;

revoke all on function private.provision_profile(uuid,text,jsonb) from public, anon, authenticated;
revoke all on function private.handle_new_auth_user() from public, anon, authenticated;
revoke all on function private.handle_auth_email_change() from public, anon, authenticated;
revoke all on function public.ensure_my_profile() from public, anon, authenticated;
grant execute on function public.ensure_my_profile() to authenticated;

commit;

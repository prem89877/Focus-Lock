-- Purpose: accountability partnerships with explicit consent. The protected user (user_id)
-- owns the relationship; the partner consents by accepting a token. Either side may revoke.
begin;

create table public.accountability_partners (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null constraint accountability_partners_user_fk
                    references public.profiles(id) on delete cascade,
  partner_user_id uuid constraint accountability_partners_partner_fk
                    references public.profiles(id) on delete cascade,
  invited_email   text,            -- optional: binds the token to one verified email
  token_hash      bytea not null,  -- SHA-256 of the raw token; raw token is never stored
  status          text not null default 'pending',
  expires_at      timestamptz not null,
  accepted_at     timestamptz,
  revoked_at      timestamptz,
  revoked_by      uuid constraint accountability_partners_revoked_by_fk
                    references public.profiles(id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  constraint accountability_partners_status_chk check (status in ('pending','active','revoked')),
  constraint accountability_partners_self_chk check (partner_user_id is distinct from user_id),
  constraint accountability_partners_active_chk
    check (status <> 'active' or (partner_user_id is not null and accepted_at is not null)),
  constraint accountability_partners_revoked_chk check ((status = 'revoked') = (revoked_at is not null)),
  constraint accountability_partners_hash_uq unique (token_hash),
  constraint accountability_partners_hash_len_chk check (octet_length(token_hash) = 32),
  constraint accountability_partners_expiry_chk
    check (expires_at > created_at and expires_at <= created_at + interval '30 days')
);
create unique index accountability_partners_active_uq
  on public.accountability_partners (user_id, partner_user_id) where status = 'active';
create index accountability_partners_user_idx on public.accountability_partners (user_id, status);
create index accountability_partners_partner_idx on public.accountability_partners (partner_user_id, status);
create index accountability_partners_revoked_by_idx on public.accountability_partners (revoked_by);

create trigger accountability_partners_set_updated_at before update on public.accountability_partners
  for each row execute function private.set_updated_at();

alter table public.accountability_partners enable row level security;
revoke all on public.accountability_partners from public, anon, authenticated, service_role;
grant select on public.accountability_partners to service_role;
-- token_hash is deliberately not granted.
grant select (id, user_id, partner_user_id, invited_email, status, expires_at, accepted_at,
  revoked_at, revoked_by, created_at, updated_at)
  on public.accountability_partners to authenticated;

create policy accountability_partners_select on public.accountability_partners for select to authenticated
  using (user_id = (select auth.uid()) or partner_user_id = (select auth.uid()));

-- Caller generates a 32+ byte random token, sends SHA-256(token), shares the raw token once.
create function public.invite_accountability_partner(
  p_token_hash bytea, p_invited_email text default null, p_ttl interval default interval '7 days'
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_user(); v_id uuid;
begin
  if p_ttl is null or p_ttl <= interval '0' or p_ttl > interval '30 days' then
    raise exception 'invalid invitation lifetime' using errcode = '22023';
  end if;
  perform public.ensure_my_profile();
  insert into public.accountability_partners (user_id, invited_email, token_hash, expires_at)
  values (v_uid, nullif(lower(btrim(p_invited_email)), ''), p_token_hash, now() + p_ttl)
  returning id into v_id;
  perform private.record_audit_event('accountability.invited', 'accountability_partner', v_id);
  return v_id;
end $$;

create function public.accept_accountability_invitation(p_token text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_user();
  v_row public.accountability_partners%rowtype;
begin
  select * into v_row from public.accountability_partners
   where token_hash = sha256(convert_to(coalesce(p_token, ''), 'UTF8')) for update;
  if v_row.id is null or v_row.status <> 'pending' or v_row.expires_at <= now()
     or v_row.user_id = v_uid
     or (v_row.invited_email is not null and not exists (
           select 1 from auth.users u where u.id = v_uid
             and lower(u.email) = v_row.invited_email and u.email_confirmed_at is not null)) then
    raise exception 'invalid or expired invitation' using errcode = '22023';
  end if;
  perform public.ensure_my_profile();
  update public.accountability_partners
     set status = 'active', partner_user_id = v_uid, accepted_at = now()
   where id = v_row.id;
  perform private.record_audit_event('accountability.accepted', 'accountability_partner', v_row.id);
  return v_row.id;
end $$;

-- Either side may end the relationship (or withdraw a pending invitation).
create function public.revoke_accountability_partner(p_partnership_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_user();
begin
  update public.accountability_partners
     set status = 'revoked', revoked_at = now(), revoked_by = v_uid
   where id = p_partnership_id and status <> 'revoked'
     and (user_id = v_uid or partner_user_id = v_uid);
  if not found then raise exception 'not allowed' using errcode = '42501'; end if;
  perform private.record_audit_event('accountability.revoked', 'accountability_partner', p_partnership_id);
end $$;

-- Display names only; no email or other profile data is exposed.
create function public.list_my_accountability_partners()
returns table (partnership_id uuid, my_role text, other_display_name text, status text)
language sql stable security definer set search_path = '' as $$
  select a.id, case when a.user_id = auth.uid() then 'protected' else 'partner' end,
         p.display_name, a.status
    from public.accountability_partners a
    left join public.profiles p
      on p.id = case when a.user_id = auth.uid() then a.partner_user_id else a.user_id end
   where a.user_id = auth.uid() or a.partner_user_id = auth.uid();
$$;

do $$
declare f text;
begin
  foreach f in array array[
    'public.invite_accountability_partner(bytea,text,interval)',
    'public.accept_accountability_invitation(text)',
    'public.revoke_accountability_partner(uuid)',
    'public.list_my_accountability_partners()'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

commit;

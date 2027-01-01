-- Purpose: the only write path for families, memberships and invitations.
begin;

create function private.require_user() returns uuid
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null then
    raise exception 'authentication required' using errcode = '42501';
  end if;
  return auth.uid();
end $$;

-- Locks the family row (serialises membership changes; later quota checks rely on it),
-- then checks the caller's role.
create function private.lock_family_as(p_family_id uuid, p_roles text[]) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_user();
  perform 1 from public.families where id = p_family_id for update;
  if not private.has_family_role(p_family_id, p_roles) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
end $$;

create function public.create_family(p_name text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_user(); v_id uuid;
begin
  insert into public.families (name, created_by) values (btrim(p_name), v_uid) returning id into v_id;
  insert into public.family_memberships (family_id, user_id, role) values (v_id, v_uid, 'owner');
  perform private.record_audit_event('family.created', 'family', v_id, v_id);
  return v_id;
end $$;

-- Caller generates a 32+ byte random token, sends SHA-256(token) here, shares the raw token once.
create function public.create_family_invitation(
  p_family_id uuid, p_token_hash bytea, p_role text default 'member',
  p_invited_email text default null, p_ttl interval default interval '7 days'
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  perform private.lock_family_as(p_family_id,
    case when p_role = 'admin' then array['owner'] else array['owner','admin'] end);
  if p_ttl is null or p_ttl <= interval '0' or p_ttl > interval '30 days' then
    raise exception 'invalid invitation lifetime' using errcode = '22023';
  end if;
  insert into public.family_invitations (family_id, invited_by, invited_email, role, token_hash, expires_at)
  values (p_family_id, auth.uid(), nullif(lower(btrim(p_invited_email)), ''), p_role, p_token_hash, now() + p_ttl)
  returning id into v_id;
  perform private.record_audit_event('family.invitation_created', 'family_invitation', v_id, p_family_id,
    jsonb_build_object('role', p_role));
  return v_id;
end $$;

create function public.revoke_family_invitation(p_invitation_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_family uuid; v_role text;
begin
  select family_id, role into v_family, v_role from public.family_invitations where id = p_invitation_id;
  if v_family is null then raise exception 'not allowed' using errcode = '42501'; end if;
  perform private.lock_family_as(v_family,
    case when v_role = 'admin' then array['owner'] else array['owner','admin'] end);
  update public.family_invitations set revoked_at = now(), revoked_by = auth.uid()
   where id = p_invitation_id and accepted_at is null and revoked_at is null;
  if not found then raise exception 'invitation is not pending' using errcode = '22023'; end if;
  perform private.record_audit_event('family.invitation_revoked', 'family_invitation', p_invitation_id, v_family);
end $$;

create function public.accept_family_invitation(p_token text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_user();
  v_hash bytea := sha256(convert_to(coalesce(p_token, ''), 'UTF8'));
  v_family uuid;
  v_inv public.family_invitations%rowtype;
begin
  select family_id into v_family from public.family_invitations where token_hash = v_hash;
  -- Lock order family -> invitation, same as other functions.
  perform 1 from public.families where id = v_family and status = 'active' for update;
  if not found then raise exception 'invalid or expired invitation' using errcode = '22023'; end if;

  select * into v_inv from public.family_invitations where token_hash = v_hash for update;
  if v_inv.accepted_at is not null or v_inv.revoked_at is not null or v_inv.expires_at <= now()
     or (v_inv.invited_email is not null and not exists (
           select 1 from auth.users u where u.id = v_uid
             and lower(u.email) = v_inv.invited_email and u.email_confirmed_at is not null)) then
    raise exception 'invalid or expired invitation' using errcode = '22023';
  end if;

  perform public.ensure_my_profile();
  insert into public.family_memberships (family_id, user_id, role) values (v_family, v_uid, v_inv.role);
  update public.family_invitations set accepted_at = now(), accepted_by = v_uid where id = v_inv.id;
  perform private.record_audit_event('family.member_joined', 'family', v_family, v_family,
    jsonb_build_object('role', v_inv.role, 'invitation_id', v_inv.id));
  return v_family;
end $$;

create function public.list_family_members(p_family_id uuid)
returns table (user_id uuid, display_name text, role text, joined_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select m.user_id, p.display_name, m.role, m.joined_at
  from public.family_memberships m join public.profiles p on p.id = m.user_id
  where m.family_id = p_family_id and m.status = 'active' and private.is_family_member(p_family_id);
$$;

create function public.change_family_member_role(p_family_id uuid, p_user_id uuid, p_role text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.lock_family_as(p_family_id, array['owner']);
  if p_role is null or p_role not in ('admin','member') then
    raise exception 'role must be admin or member' using errcode = '22023';
  end if;
  update public.family_memberships set role = p_role
   where family_id = p_family_id and user_id = p_user_id and status = 'active' and role <> 'owner';
  if not found then raise exception 'member not found' using errcode = '22023'; end if;
  perform private.record_audit_event('family.role_changed', 'profile', p_user_id, p_family_id,
    jsonb_build_object('role', p_role));
end $$;

create function public.transfer_family_ownership(p_family_id uuid, p_new_owner uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.lock_family_as(p_family_id, array['owner']);
  if not exists (select 1 from public.family_memberships where family_id = p_family_id
                 and user_id = p_new_owner and status = 'active' and role <> 'owner') then
    raise exception 'member not found' using errcode = '22023';
  end if;
  update public.family_memberships set role = 'admin'
   where family_id = p_family_id and user_id = auth.uid() and status = 'active';
  update public.family_memberships set role = 'owner'
   where family_id = p_family_id and user_id = p_new_owner and status = 'active';
  perform private.record_audit_event('family.ownership_transferred', 'profile', p_new_owner, p_family_id);
end $$;

create function public.remove_family_member(p_family_id uuid, p_user_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_role text;
begin
  perform private.lock_family_as(p_family_id, array['owner','admin']);
  select role into v_role from public.family_memberships
   where family_id = p_family_id and user_id = p_user_id and status = 'active';
  -- Owner is never removable; only the owner may remove an admin.
  if v_role is null or v_role = 'owner'
     or (v_role = 'admin' and not private.has_family_role(p_family_id, array['owner'])) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  update public.family_memberships set status = 'removed', ended_at = now()
   where family_id = p_family_id and user_id = p_user_id and status = 'active';
  perform private.record_audit_event('family.member_removed', 'profile', p_user_id, p_family_id);
end $$;

create function public.archive_family(p_family_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform private.lock_family_as(p_family_id, array['owner']);
  perform private.record_audit_event('family.archived', 'family', p_family_id, p_family_id);
  update public.family_invitations set revoked_at = now(), revoked_by = auth.uid()
   where family_id = p_family_id and accepted_at is null and revoked_at is null;
  update public.families set status = 'archived' where id = p_family_id;
  update public.family_memberships set status = 'removed', ended_at = now()
   where family_id = p_family_id and status = 'active';
end $$;

revoke all on function private.require_user() from public, anon, authenticated;
revoke all on function private.lock_family_as(uuid,text[]) from public, anon, authenticated;

do $$
declare f text;
begin
  foreach f in array array[
    'public.create_family(text)',
    'public.create_family_invitation(uuid,bytea,text,text,interval)',
    'public.revoke_family_invitation(uuid)',
    'public.accept_family_invitation(text)',
    'public.list_family_members(uuid)',
    'public.change_family_member_role(uuid,uuid,text)',
    'public.transfer_family_ownership(uuid,uuid)',
    'public.remove_family_member(uuid,uuid)',
    'public.archive_family(uuid)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

commit;

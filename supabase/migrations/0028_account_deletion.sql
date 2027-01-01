-- Purpose: account deletion. The server calls account_deletion_blockers() and then the Supabase
-- Auth admin API (deleteUser). The auth.users delete cascades to profiles and from there to
-- memberships, devices, credentials, rules, policies, unlocks, logs and statistics.
-- Subscriptions and payment records are kept with the owner/payer reference set to null.
begin;

create function public.account_deletion_blockers(p_user_id uuid)
returns table (family_id uuid, family_name text)
language sql stable security definer set search_path = '' as $$
  select f.id, f.name
    from public.family_memberships m join public.families f on f.id = m.family_id
   where m.user_id = p_user_id and m.status = 'active' and m.role = 'owner' and f.status = 'active'
     and (p_user_id = auth.uid() or auth.uid() is null);
$$;

-- Runs inside the deleting transaction, whichever path deletes the profile.
create function private.prepare_profile_deletion() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.family_memberships m join public.families f on f.id = m.family_id
              where m.user_id = old.id and m.status = 'active' and m.role = 'owner'
                and f.status = 'active') then
    raise exception 'transfer ownership or archive your family before deleting the account'
      using errcode = '23514';
  end if;
  -- Other people's rows that hold this person's e-mail address.
  if old.email is not null then
    update public.family_invitations
       set invited_email = null,
           revoked_at = case when accepted_at is null then coalesce(revoked_at, now())
                             else revoked_at end
     where invited_email = lower(old.email);
    update public.accountability_partners
       set invited_email = null,
           status = case when status = 'pending' then 'revoked' else status end,
           revoked_at = case when status = 'pending' then now() else revoked_at end
     where invited_email = lower(old.email);
  end if;
  update public.subscriptions set cancel_requested_at = coalesce(cancel_requested_at, now())
   where user_id = old.id;
  perform private.record_audit_event('account.deleted', 'profile', old.id, null,
    '{}'::jsonb, 'system', 'account.deleted:' || old.id::text);
  return old;
end $$;

create trigger profiles_prepare_deletion before delete on public.profiles
  for each row execute function private.prepare_profile_deletion();

revoke all on function private.prepare_profile_deletion() from public, anon, authenticated;
revoke all on function public.account_deletion_blockers(uuid) from public, anon, authenticated;
grant execute on function public.account_deletion_blockers(uuid) to authenticated, service_role;

commit;

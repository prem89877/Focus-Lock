-- Run after all migrations, on a DISPOSABLE database only: psql -v ON_ERROR_STOP=1 -f 001_phase1_tests.sql
-- Everything is rolled back.
begin;

-- Phase 5 fixture (rolled back with the test): this file does not test billing, so every new
-- family gets a running Family plan.
create function public.test_grant_family_plan() returns trigger
language plpgsql security definer set search_path = '' as $f$
begin
  insert into public.subscriptions (scope_type, family_id, plan_id, status, current_period_end)
  select 'family', new.id, p.id, 'active', now() + interval '1 day'
    from public.subscription_plans p where p.code = 'family';
  return null;
end $f$;
create trigger test_grant_family_plan after insert on public.families
  for each row execute function public.test_grant_family_plan();

create function pg_temp.login(p uuid) returns void language sql as
$$ select set_config('request.jwt.claims', json_build_object('sub', p)::text, true) $$;
create function pg_temp.ok(c boolean, m text) returns void language plpgsql as
$$ begin if c is not true then raise exception 'FAIL: %', m; end if; raise notice 'ok - %', m; end $$;
create function pg_temp.denied(q text, m text) returns void language plpgsql as
$$ declare failed boolean := false;
begin
  begin execute q; exception when others then failed := true; end;
  perform pg_temp.ok(failed, m);
end $$;
grant execute on function pg_temp.login(uuid), pg_temp.ok(boolean,text), pg_temp.denied(text,text)
  to authenticated, service_role;

-- A=owner, B=member, C=outsider (own family), G=OAuth user without email
insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data) values
 ('00000000-0000-0000-0000-00000000000a','a@test.invalid',now(),'{}'),
 ('00000000-0000-0000-0000-00000000000b','b@test.invalid',now(),'{}'),
 ('00000000-0000-0000-0000-00000000000c','c@test.invalid',now(),'{}'),
 ('00000000-0000-0000-0000-00000000000d',null,null,'{"full_name":"Google User"}');

select pg_temp.ok((select email is null and display_name = 'Google User' from public.profiles
  where id = '00000000-0000-0000-0000-00000000000d'), 'OAuth profile without email');

set local role authenticated;

-- A creates family and invites
select pg_temp.login('00000000-0000-0000-0000-00000000000a');
select set_config('t.fam', public.create_family('Fam A')::text, true);
select public.create_family_invitation(current_setting('t.fam')::uuid, sha256(convert_to('tok-b','UTF8')));
select set_config('t.rev', public.create_family_invitation(current_setting('t.fam')::uuid,
  sha256(convert_to('tok-rev','UTF8')))::text, true);
select public.revoke_family_invitation(current_setting('t.rev')::uuid);
select pg_temp.denied('select token_hash from public.family_invitations', 'token hash unreadable');

reset role;
insert into public.family_invitations (family_id, token_hash, created_at, expires_at)
values (current_setting('t.fam')::uuid, sha256(convert_to('tok-old','UTF8')),
        now() - interval '2 days', now() - interval '1 day');
set local role authenticated;

select pg_temp.login('00000000-0000-0000-0000-00000000000c');
select pg_temp.denied($q$select public.accept_family_invitation('tok-rev')$q$, 'revoked invitation rejected');
select pg_temp.denied($q$select public.accept_family_invitation('tok-old')$q$, 'expired invitation rejected');
select public.create_family('Fam C');
select pg_temp.ok((select count(*) = 1 from public.families), 'cross-family: families hidden');
select pg_temp.ok((select count(*) = 1 from public.profiles), 'cross-user: only own profile');
select pg_temp.ok((select count(*) = 0 from public.family_invitations), 'cross-family: invitations hidden');
select pg_temp.ok((select count(*) = 0 from public.list_family_members(current_setting('t.fam')::uuid)),
  'cross-family: roster hidden');
select pg_temp.denied(format('select public.remove_family_member(%L, %L)', current_setting('t.fam'),
  '00000000-0000-0000-0000-00000000000a'), 'outsider cannot remove members');

-- B joins as member
select pg_temp.login('00000000-0000-0000-0000-00000000000b');
select public.accept_family_invitation('tok-b');
select pg_temp.denied($q$select public.accept_family_invitation('tok-b')$q$, 'invitation single use');
select pg_temp.denied($q$update public.family_memberships set role = 'owner'$q$, 'no direct role update');
select pg_temp.denied(format($q$insert into public.family_memberships (family_id,user_id,role)
  values (%L, auth.uid(), 'admin')$q$, current_setting('t.fam')), 'no self-insert');
select pg_temp.denied(format('select public.change_family_member_role(%L, auth.uid(), %L)',
  current_setting('t.fam'), 'admin'), 'no role escalation');
select pg_temp.denied(format($q$select public.create_family_invitation(%L, sha256('x'::bytea))$q$,
  current_setting('t.fam')), 'member cannot invite');

select set_config('t.dev', public.register_device('android','B phone')::text, true);
select pg_temp.ok((select public.request_device_family_assignment(current_setting('t.dev')::uuid,
  current_setting('t.fam')::uuid) = 'pending'), 'member assignment is pending');
select pg_temp.denied(format('select public.decide_device_family_request(%L, true)',
  current_setting('t.dev')), 'member cannot approve own device');
select pg_temp.denied('select * from private.device_credentials', 'credentials unreadable');
select pg_temp.denied($q$select public.verify_device_credential(sha256('x'::bytea))$q$, 'credential RPC server-only');
select pg_temp.denied('select * from private.audit_events', 'audit unreadable');

select pg_temp.login('00000000-0000-0000-0000-00000000000c');
select pg_temp.ok((select count(*) = 0 from public.devices), 'cross-family: devices hidden');
select pg_temp.denied(format('select public.revoke_device(%L)', current_setting('t.dev')), 'cross-user revoke blocked');

select pg_temp.login('00000000-0000-0000-0000-00000000000a');
select public.decide_device_family_request(current_setting('t.dev')::uuid, true);
select pg_temp.login('00000000-0000-0000-0000-00000000000b');
select pg_temp.denied(format('select public.revoke_device(%L)', current_setting('t.dev')),
  'member cannot revoke family device');
select pg_temp.denied(format('select public.unassign_family_device(%L)', current_setting('t.dev')),
  'member cannot unassign family device');

-- Server credential lifecycle
reset role;
set local role service_role;
select public.issue_device_credential(current_setting('t.dev')::uuid, sha256('s1'::bytea));
select pg_temp.ok(public.verify_device_credential(sha256('s1'::bytea)) = current_setting('t.dev')::uuid,
  'credential verifies');
select public.revoke_device_credentials(current_setting('t.dev')::uuid);
select pg_temp.ok(public.verify_device_credential(sha256('s1'::bytea)) is null, 'revoked credential rejected');
reset role;

select pg_temp.denied('delete from private.audit_events', 'audit is append-only');
select pg_temp.denied($q$delete from auth.users where id = '00000000-0000-0000-0000-00000000000a';
  set constraints all immediate$q$, 'owner deletion blocked while family active');
delete from auth.users where id = '00000000-0000-0000-0000-00000000000b';
select pg_temp.ok(not exists (select 1 from public.devices where id = current_setting('t.dev')::uuid),
  'member deletion cascades devices');

rollback;

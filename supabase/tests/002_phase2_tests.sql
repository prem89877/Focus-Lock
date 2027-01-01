-- Run after all migrations, on a DISPOSABLE database only: psql -v ON_ERROR_STOP=1 -f 002_phase2_tests.sql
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

-- This file registers more devices than the Free plan allows, so its users get Premium.
create function public.test_grant_premium() returns trigger
language plpgsql security definer set search_path = '' as $f$
begin
  insert into public.subscriptions (scope_type, user_id, plan_id, status, current_period_end)
  select 'user', new.id, p.id, 'active', now() + interval '1 day'
    from public.subscription_plans p where p.code = 'premium_individual';
  return null;
end $f$;
create trigger test_grant_premium after insert on public.profiles
  for each row execute function public.test_grant_premium();

create function pg_temp.login(p uuid) returns void language sql as
$$ select set_config('request.jwt.claims', json_build_object('sub', p)::text, true) $$;
create function pg_temp.ok(c boolean, m text) returns void language plpgsql as
$$ begin if c is not true then raise exception 'FAIL: %', m; end if; raise notice 'ok - %', m; end $$;
-- Passes only when the statement fails with exactly the expected SQLSTATE.
create function pg_temp.fails(q text, code text, m text) returns void language plpgsql as
$$ declare got text := 'none';
begin
  begin execute q; exception when others then got := sqlstate; end;
  perform pg_temp.ok(got = code, m || ' (expected ' || code || ', got ' || got || ')');
end $$;
create function pg_temp.v(k text) returns uuid language sql stable as
$$ select current_setting('t.' || k)::uuid $$;
grant execute on function pg_temp.login(uuid), pg_temp.ok(boolean,text),
  pg_temp.fails(text,text,text), pg_temp.v(text) to authenticated, service_role, anon;

-- A=owner, B=member, D=admin, C=outsider
insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data) values
 ('00000000-0000-0000-0000-00000000000a','a@test.invalid',now(),'{}'),
 ('00000000-0000-0000-0000-00000000000b','b@test.invalid',now(),'{}'),
 ('00000000-0000-0000-0000-00000000000c','c@test.invalid',now(),'{}'),
 ('00000000-0000-0000-0000-00000000000d','d@test.invalid',now(),'{}');

-- Catalog is maintained by the server.
set local role service_role;
insert into public.blocking_categories (id, code, name)
values ('10000000-0000-0000-0000-000000000001','test_social','Test social');
insert into public.category_entries (category_id, entry_type, domain)
values ('10000000-0000-0000-0000-000000000001','domain','social.test.invalid');
insert into public.category_entries (category_id, entry_type, platform_id, app_identifier)
select '10000000-0000-0000-0000-000000000001','app', id, 'com.example.social'
  from public.platforms where code = 'android';
select pg_temp.fails($q$insert into public.category_entries (category_id, entry_type, platform_id, app_identifier)
  select '10000000-0000-0000-0000-000000000001','app', id, 'com.example.x' from public.platforms
  where code = 'ios'$q$, '23514', 'iOS app identifiers rejected');
select pg_temp.fails($q$insert into public.category_entries (category_id, entry_type, domain)
  values ('10000000-0000-0000-0000-000000000001','domain','https://x.com/a')$q$, '23514', 'URL rejected in catalog');
reset role;

set local role authenticated;
select pg_temp.login('00000000-0000-0000-0000-00000000000a');
select set_config('t.fam', public.create_family('Fam A')::text, true);
select public.create_family_invitation(pg_temp.v('fam'), sha256(convert_to('tok-b','UTF8')));
select public.create_family_invitation(pg_temp.v('fam'), sha256(convert_to('tok-d','UTF8')), 'admin');
select pg_temp.login('00000000-0000-0000-0000-00000000000b');
select public.accept_family_invitation('tok-b');
select set_config('t.bphone', public.register_device('android','B family phone')::text, true);
select set_config('t.blap', public.register_device('windows','B laptop')::text, true);
select set_config('t.bios', public.register_device('ios','B iPhone')::text, true);
select public.request_device_family_assignment(pg_temp.v('bphone'), pg_temp.v('fam'));
select pg_temp.login('00000000-0000-0000-0000-00000000000d');
select public.accept_family_invitation('tok-d');
select public.decide_device_family_request(pg_temp.v('bphone'), true);
select pg_temp.login('00000000-0000-0000-0000-00000000000c');
select set_config('t.cfam', public.create_family('Fam C')::text, true);
select set_config('t.cphone', public.register_device('android','C phone')::text, true);
select public.request_device_family_assignment(pg_temp.v('cphone'), pg_temp.v('cfam'));

-- Personal rule (B)
select pg_temp.login('00000000-0000-0000-0000-00000000000b');
select set_config('t.prule', public.create_blocking_rule('B personal')::text, true);
select public.add_rule_target(pg_temp.v('prule'), 'category', p_category_id => '10000000-0000-0000-0000-000000000001');
select public.add_rule_target(pg_temp.v('prule'), 'domain', p_domain => ' Video.Test.Invalid ');
select public.add_rule_target(pg_temp.v('prule'), 'app', p_platform_code => 'windows', p_app_identifier => 'Game.EXE');
select pg_temp.ok(exists (select 1 from public.rule_targets where domain = 'video.test.invalid')
  and exists (select 1 from public.rule_targets where app_identifier = 'game.exe'), 'targets normalised');
select pg_temp.fails($q$select public.add_rule_target(pg_temp.v('prule'), 'domain', p_domain => '10.0.0.1')$q$,
  '23514', 'IP address rejected');
select pg_temp.fails($q$select public.add_rule_target(pg_temp.v('prule'), 'app', p_platform_code => 'chrome',
  p_app_identifier => 'com.example.app')$q$, '23514', 'browser extension cannot block apps');
select pg_temp.fails($q$select public.add_rule_target(pg_temp.v('prule'), 'domain', p_domain => 'a.test.invalid',
  p_app_identifier => 'x')$q$, '23514', 'mixed target shape rejected');
select pg_temp.fails($q$select public.add_rule_target(pg_temp.v('prule'), 'domain', p_domain => 'video.test.invalid')$q$,
  '23505', 'duplicate target rejected');
select public.add_rule_target(pg_temp.v('prule'), 'ios_selection',
  p_ios_selection_ref => gen_random_uuid(), p_ios_device_id => pg_temp.v('bios'));
select pg_temp.fails($q$select public.add_rule_target(pg_temp.v('prule'), 'ios_selection',
  p_ios_selection_ref => gen_random_uuid(), p_ios_device_id => pg_temp.v('blap'))$q$,
  '23514', 'iOS selection needs an iOS device');
select public.assign_rule_to_device(pg_temp.v('prule'), pg_temp.v('blap'));
select public.assign_rule_to_device(pg_temp.v('prule'), pg_temp.v('blap'));
select pg_temp.ok((select count(*) = 1 from public.rule_device_assignments), 'assignment is idempotent');
select pg_temp.fails($q$select public.assign_rule_to_device(pg_temp.v('prule'), pg_temp.v('bphone'))$q$,
  '23514', 'personal rule cannot use a family device');
select pg_temp.fails($q$select public.assign_rule_to_device(pg_temp.v('prule'), pg_temp.v('cphone'))$q$,
  '23514', 'personal rule cannot use another user''s device');
select pg_temp.fails($q$update public.blocking_rules set is_enabled = false$q$, '42501', 'no direct rule update');
select pg_temp.fails($q$insert into public.blocking_rules (user_id, name) values (auth.uid(), 'x')$q$,
  '42501', 'no direct rule insert');
select pg_temp.fails($q$update public.blocking_categories set name = 'x'$q$, '42501', 'catalog read-only');
select pg_temp.fails($q$select public.create_blocking_rule('x', pg_temp.v('fam'))$q$,
  '42501', 'member cannot create family rule');

-- Schedules
select set_config('t.sched', public.add_rule_schedule(pg_temp.v('prule'), array[5,1,5]::smallint[],
  '22:00', '06:00', 'Asia/Kolkata')::text, true);
select pg_temp.ok((select is_overnight and days_of_week = array[1,5]::smallint[] from public.rule_schedules),
  'overnight schedule, days normalised');
select public.update_rule_schedule(pg_temp.v('sched'), array[1]::smallint[], '00:00', '24:00', 'UTC');
select pg_temp.ok((select not is_overnight from public.rule_schedules), 'full day is not overnight');
select pg_temp.fails($q$select public.add_rule_schedule(pg_temp.v('prule'), array[1]::smallint[],
  '09:00', '10:00', 'Mars/Base')$q$, '23514', 'unknown time zone rejected');
select pg_temp.fails($q$select public.add_rule_schedule(pg_temp.v('prule'), array[1]::smallint[],
  '09:00', '10:00', 'IST')$q$, '23514', 'time zone abbreviation rejected');
select pg_temp.fails($q$select public.add_rule_schedule(pg_temp.v('prule'), array[8]::smallint[],
  '09:00', '10:00', 'UTC')$q$, '23514', 'invalid weekday rejected');
select pg_temp.fails($q$select public.add_rule_schedule(pg_temp.v('prule'), array[]::smallint[],
  '09:00', '10:00', 'UTC')$q$, '23514', 'empty weekdays rejected');
select pg_temp.fails($q$select public.add_rule_schedule(pg_temp.v('prule'), array[1]::smallint[],
  '09:00', '09:00', 'UTC')$q$, '23514', 'zero length window rejected');

-- Cross-user isolation
select pg_temp.login('00000000-0000-0000-0000-00000000000c');
select pg_temp.ok((select count(*) = 0 from public.blocking_rules)
  and (select count(*) = 0 from public.rule_targets)
  and (select count(*) = 0 from public.rule_schedules)
  and (select count(*) = 0 from public.rule_device_assignments), 'cross-user: rules hidden');
select pg_temp.fails($q$select public.delete_blocking_rule(pg_temp.v('prule'))$q$, '42501', 'cross-user delete blocked');
select pg_temp.fails($q$select public.delete_rule_schedule(pg_temp.v('sched'))$q$, '42501', 'cross-user schedule blocked');
select pg_temp.fails($q$select public.assign_rule_to_device(pg_temp.v('prule'), pg_temp.v('cphone'))$q$,
  '42501', 'cross-user assign blocked');
select pg_temp.login('00000000-0000-0000-0000-00000000000a');
select pg_temp.ok((select count(*) = 0 from public.blocking_rules), 'family owner cannot see personal rules');

-- Family rule: managed by admin, visible to the assigned member
select pg_temp.login('00000000-0000-0000-0000-00000000000d');
select set_config('t.frule', public.create_blocking_rule('Family rule', pg_temp.v('fam'))::text, true);
select set_config('t.ftarget', public.add_rule_target(pg_temp.v('frule'), 'domain', p_domain => 'games.test.invalid')::text, true);
select public.assign_rule_to_device(pg_temp.v('frule'), pg_temp.v('bphone'));
select pg_temp.fails($q$select public.assign_rule_to_device(pg_temp.v('frule'), pg_temp.v('blap'))$q$,
  '23514', 'family rule cannot use a personal device');
select pg_temp.fails($q$select public.assign_rule_to_device(pg_temp.v('frule'), pg_temp.v('cphone'))$q$,
  '23514', 'family rule cannot use another family''s device');

select pg_temp.login('00000000-0000-0000-0000-00000000000b');
select pg_temp.ok((select count(*) = 2 from public.blocking_rules), 'member sees assigned family rule');
select pg_temp.fails($q$select public.update_blocking_rule(pg_temp.v('frule'), p_is_enabled => false)$q$,
  '42501', 'member cannot disable family rule');
select pg_temp.fails($q$select public.delete_blocking_rule(pg_temp.v('frule'))$q$, '42501', 'member cannot delete family rule');
select pg_temp.fails($q$select public.remove_rule_target(pg_temp.v('ftarget'))$q$, '42501', 'member cannot remove target');
select pg_temp.fails($q$select public.unassign_rule_from_device(pg_temp.v('frule'), pg_temp.v('bphone'))$q$,
  '42501', 'member cannot unassign family rule');

select pg_temp.login('00000000-0000-0000-0000-00000000000c');
select pg_temp.ok((select count(*) = 0 from public.blocking_rules), 'cross-family: rules hidden');
select pg_temp.fails($q$select public.add_rule_target(pg_temp.v('frule'), 'domain', p_domain => 'x.test.invalid')$q$,
  '42501', 'cross-family write blocked');

reset role;
set local role anon;
select pg_temp.fails('select * from public.blocking_rules', '42501', 'anon cannot read rules');
select pg_temp.fails($q$select public.create_blocking_rule('x')$q$, '42501', 'anon cannot call rule RPC');
reset role;

-- Database invariants, checked without RLS or functions in the way
select pg_temp.fails($q$insert into public.blocking_rules (name) values ('none')$q$, '23514', 'XOR: no scope rejected');
select pg_temp.fails($q$insert into public.blocking_rules (user_id, family_id, name)
  values ('00000000-0000-0000-0000-00000000000a', pg_temp.v('fam'), 'both')$q$, '23514', 'XOR: two scopes rejected');
select pg_temp.fails($q$update public.blocking_rules set user_id = null, family_id = pg_temp.v('fam')
  where id = pg_temp.v('prule')$q$, '23514', 'rule scope immutable');
select pg_temp.fails($q$insert into public.rule_device_assignments (rule_id, device_id)
  values (pg_temp.v('frule'), pg_temp.v('blap'))$q$, '23514', 'direct insert also checks eligibility');
select pg_temp.ok((select revision > 1 from public.blocking_rules where id = pg_temp.v('prule')), 'revision bumps');

-- Scope change prunes links that no longer match
set local role authenticated;
select pg_temp.login('00000000-0000-0000-0000-00000000000b');
select public.request_device_family_assignment(pg_temp.v('blap'), pg_temp.v('fam'));
select pg_temp.ok(exists (select 1 from public.rule_device_assignments where device_id = pg_temp.v('blap')),
  'pending request keeps personal assignment');
select pg_temp.login('00000000-0000-0000-0000-00000000000a');
select public.decide_device_family_request(pg_temp.v('blap'), true);
reset role;
select pg_temp.ok(not exists (select 1 from public.rule_device_assignments where device_id = pg_temp.v('blap')),
  'joining a family prunes personal assignment');
set local role authenticated;
select public.assign_rule_to_device(pg_temp.v('frule'), pg_temp.v('blap'));
select public.revoke_device(pg_temp.v('blap'));
select pg_temp.fails($q$select public.assign_rule_to_device(pg_temp.v('frule'), pg_temp.v('blap'))$q$,
  '23514', 'revoked device rejected');
reset role;
select pg_temp.ok(not exists (select 1 from public.rule_device_assignments where device_id = pg_temp.v('blap')),
  'revocation prunes assignments');

-- Account deletion with several assignments on the same rule must cascade cleanly
set local role authenticated;
select pg_temp.login('00000000-0000-0000-0000-00000000000c');
select set_config('t.crule', public.create_blocking_rule('C rule')::text, true);
select public.cancel_device_family_request(pg_temp.v('cphone'))
 where exists (select 1 from public.devices where id = pg_temp.v('cphone') and family_requested_id is not null);
select public.unassign_family_device(pg_temp.v('cphone'));
select set_config('t.cphone2', public.register_device('android','C phone 2')::text, true);
select set_config('t.cphone3', public.register_device('android','C phone 3')::text, true);
select public.assign_rule_to_device(pg_temp.v('crule'), pg_temp.v('cphone'));
select public.assign_rule_to_device(pg_temp.v('crule'), pg_temp.v('cphone2'));
select public.assign_rule_to_device(pg_temp.v('crule'), pg_temp.v('cphone3'));
select public.archive_family(pg_temp.v('cfam'));
reset role;
delete from auth.users where id = '00000000-0000-0000-0000-00000000000c';
set constraints all immediate;
select pg_temp.ok(not exists (select 1 from public.blocking_rules where id = pg_temp.v('crule')),
  'account deletion cascades personal rules');

-- Removing a member keeps the family rule and drops that member's assignments
set local role authenticated;
select pg_temp.login('00000000-0000-0000-0000-00000000000a');
select public.remove_family_member(pg_temp.v('fam'), '00000000-0000-0000-0000-00000000000b');
reset role;
select pg_temp.ok(exists (select 1 from public.blocking_rules where id = pg_temp.v('frule'))
  and not exists (select 1 from public.rule_device_assignments where rule_id = pg_temp.v('frule')),
  'removed member: rule kept, assignment pruned');

rollback;

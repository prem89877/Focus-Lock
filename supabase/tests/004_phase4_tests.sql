-- Run after all migrations, on a DISPOSABLE database only: psql -v ON_ERROR_STOP=1 -f 004_phase4_tests.sql
-- Everything is rolled back. now() is fixed inside a transaction, so time passing is simulated
-- by moving a request's stored timestamps back (pg_temp.age, superuser only).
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
create function pg_temp.fails(q text, code text, m text) returns void language plpgsql as
$$ declare got text := 'none';
begin
  begin execute q; exception when others then got := sqlstate; end;
  perform pg_temp.ok(got = code, m || ' (expected ' || code || ', got ' || got || ')');
end $$;
create function pg_temp.v(k text) returns uuid language sql stable as
$$ select current_setting('t.' || k)::uuid $$;
create function pg_temp.keep(k text, x uuid) returns void language sql as
$$ select set_config('t.' || k, x::text, true) $$;
create function pg_temp.st(k text) returns text language sql stable security definer as
$$ select status from public.unlock_requests where id = current_setting('t.' || k)::uuid $$;
create function pg_temp.drain() returns integer language plpgsql as
$$ declare r record; n integer := 0;
begin
  for r in select * from public.claim_policy_jobs('test-worker', 100) loop
    perform public.complete_policy_job(r.job_id, r.claim_token,
      public.get_policy_build_input(r.job_id, r.claim_token), 'test-1');
    n := n + 1;
  end loop;
  return n;
end $$;
create function pg_temp.unlocks(p_device uuid) returns integer language sql stable as
$$ select jsonb_array_length(document -> 'unlocks') from public.enforcement_policies
    where device_id = p_device order by version desc limit 1 $$;
create function pg_temp.age(k text, i interval) returns void language plpgsql as
$$ begin
  alter table public.unlock_requests disable trigger user;
  update public.unlock_requests
     set requested_at = requested_at - i, available_at = available_at - i,
         decision_deadline = decision_deadline - i, approved_at = approved_at - i,
         unlock_expires_at = unlock_expires_at - i,
         emergency_day = emergency_day - extract(day from i)::int
   where id = current_setting('t.' || k)::uuid;
  alter table public.unlock_requests enable trigger user;
end $$;
grant execute on function pg_temp.login(uuid), pg_temp.ok(boolean,text), pg_temp.fails(text,text,text),
  pg_temp.v(text), pg_temp.keep(text,uuid), pg_temp.st(text), pg_temp.drain(), pg_temp.unlocks(uuid)
  to authenticated, service_role, anon;

-- A=family owner, B=member, C=outsider, D=B's accountability partner
insert into auth.users (id, email, email_confirmed_at) values
 ('00000000-0000-0000-0000-00000000000a','a@test.invalid',now()),
 ('00000000-0000-0000-0000-00000000000b','b@test.invalid',now()),
 ('00000000-0000-0000-0000-00000000000c','c@test.invalid',now()),
 ('00000000-0000-0000-0000-00000000000d','d@test.invalid',now());
select pg_temp.keep('a','00000000-0000-0000-0000-00000000000a'),
       pg_temp.keep('b','00000000-0000-0000-0000-00000000000b'),
       pg_temp.keep('c','00000000-0000-0000-0000-00000000000c'),
       pg_temp.keep('d','00000000-0000-0000-0000-00000000000d');

set local role authenticated;
select pg_temp.login(pg_temp.v('a'));
select pg_temp.keep('fam', public.create_family('Fam A'));
select public.create_family_invitation(pg_temp.v('fam'), sha256(convert_to('fam-b','UTF8')));
select pg_temp.login(pg_temp.v('b'));
select public.accept_family_invitation('fam-b');
select pg_temp.keep('phone', public.register_device('android','B phone'));
select pg_temp.keep('laptop', public.register_device('windows','B laptop'));
select public.request_device_family_assignment(pg_temp.v('phone'), pg_temp.v('fam'));
select pg_temp.login(pg_temp.v('a'));
select public.decide_device_family_request(pg_temp.v('phone'), true);
select pg_temp.keep('frule', public.create_blocking_rule('Family rule', pg_temp.v('fam')));
select public.add_rule_target(pg_temp.v('frule'), 'domain', p_domain => 'games.test.invalid');
select public.assign_rule_to_device(pg_temp.v('frule'), pg_temp.v('phone'));
select pg_temp.login(pg_temp.v('b'));
select pg_temp.keep('r1', public.create_blocking_rule('Cooldown rule'));
select pg_temp.keep('r2', public.create_blocking_rule('Second rule'));
select public.add_rule_target(pg_temp.v('r1'), 'domain', p_domain => 'video.test.invalid');
select public.assign_rule_to_device(pg_temp.v('r1'), pg_temp.v('laptop'));
select public.assign_rule_to_device(pg_temp.v('r2'), pg_temp.v('laptop'));

-- Partnership consent
select pg_temp.keep('p1', public.invite_accountability_partner(sha256(convert_to('acc-1','UTF8'))));
select pg_temp.fails($q$select public.accept_accountability_invitation('acc-1')$q$, '22023', 'cannot partner yourself');
select pg_temp.fails($q$select token_hash from public.accountability_partners$q$, '42501', 'token hash hidden');
select public.set_rule_unlock_policy(pg_temp.v('r2'), 'accountability');
select pg_temp.fails($q$select public.create_unlock_request(pg_temp.v('r2'), pg_temp.v('laptop'))$q$,
  '22023', 'unaccepted partner cannot be used');
select pg_temp.login(pg_temp.v('d'));
select public.accept_accountability_invitation('acc-1');
select pg_temp.fails($q$select public.accept_accountability_invitation('acc-1')$q$, '22023', 'token is single use');
select pg_temp.login(pg_temp.v('c'));
select pg_temp.ok((select count(*) = 0 from public.accountability_partners), 'cross-user: partnerships hidden');
select pg_temp.fails($q$select public.revoke_accountability_partner(pg_temp.v('p1'))$q$, '42501', 'outsider cannot revoke');

-- Cooldown (the default mode)
select pg_temp.fails($q$select public.create_unlock_request(pg_temp.v('r1'), pg_temp.v('laptop'))$q$,
  '42501', 'outsider cannot request');
select pg_temp.fails($q$select public.set_rule_unlock_policy(pg_temp.v('r1'), 'flexible')$q$,
  '42501', 'outsider cannot change unlock policy');
select pg_temp.login(pg_temp.v('b'));
select pg_temp.keep('q1', public.create_unlock_request(pg_temp.v('r1'), pg_temp.v('laptop')));
select pg_temp.ok(pg_temp.st('q1') = 'cooling_down', 'default mode starts a cooldown');
select pg_temp.fails($q$select public.create_unlock_request(pg_temp.v('r1'), pg_temp.v('laptop'))$q$,
  '23505', 'duplicate active request refused');
select pg_temp.fails($q$select public.complete_unlock_cooldown(pg_temp.v('q1'))$q$, '55000', 'cooldown not over');
select pg_temp.fails($q$update public.unlock_requests set status = 'approved'$q$, '42501', 'no direct update');
select pg_temp.fails($q$insert into public.unlock_decisions (request_id, actor_type, decision)
  values (pg_temp.v('q1'), 'user', 'approved')$q$, '42501', 'no direct decision insert');
reset role;
select pg_temp.fails($q$update public.unlock_requests set status = 'approved', approved_at = now(),
  unlock_expires_at = now() where id = pg_temp.v('q1')$q$, '23514', 'guard enforces cooldown for any writer');
select pg_temp.age('q1', '29 minutes');
set local role authenticated;
select pg_temp.fails($q$select public.complete_unlock_cooldown(pg_temp.v('q1'))$q$, '55000', 'still locked at 29 min');
reset role;
select pg_temp.age('q1', '1 minute');
set local role service_role;
select pg_temp.drain();
set local role authenticated;
select pg_temp.ok(public.complete_unlock_cooldown(pg_temp.v('q1')) = 'approved', 'approved at 30 min');
reset role;
select pg_temp.ok((select unlock_expires_at = now() + interval '15 minutes' from public.unlock_requests
  where id = pg_temp.v('q1')), 'unlock window uses server time');
select pg_temp.ok((select count(*) = 1 from private.policy_generation_jobs where device_id = pg_temp.v('laptop')
  and status = 'pending' and source = 'unlock_requests'), 'approval enqueues policy job');
set local role service_role;
select pg_temp.drain();
reset role;
select pg_temp.ok(pg_temp.unlocks(pg_temp.v('laptop')) = 1, 'policy carries the unlock');
set local role authenticated;
select public.revoke_unlock(pg_temp.v('q1'), 'mistake');
set local role service_role;
select pg_temp.drain();
reset role;
select pg_temp.ok(pg_temp.st('q1') = 'revoked' and pg_temp.unlocks(pg_temp.v('laptop')) = 0,
  'revocation removes the unlock from policy');

-- Cancel
set local role authenticated;
select pg_temp.keep('q2', public.create_unlock_request(pg_temp.v('r1'), pg_temp.v('laptop')));
select public.cancel_unlock_request(pg_temp.v('q2'));
select pg_temp.fails($q$select public.cancel_unlock_request(pg_temp.v('q2'))$q$, '22023', 'cannot cancel twice');
select pg_temp.fails($q$select public.complete_unlock_cooldown(pg_temp.v('q2'))$q$, '22023', 'cancelled cannot complete');

-- Flexible and expiry
select public.set_rule_unlock_policy(pg_temp.v('r1'), 'flexible');
select pg_temp.keep('q3', public.create_unlock_request(pg_temp.v('r1'), pg_temp.v('laptop')));
select pg_temp.ok(pg_temp.st('q3') = 'approved', 'flexible is immediate');
select pg_temp.fails($q$select public.advance_unlock_requests()$q$, '42501', 'client cannot run expiry');
reset role;
select pg_temp.age('q3', '16 minutes');
set local role service_role;
select pg_temp.ok(public.advance_unlock_requests() = 1, 'one request expired');
select pg_temp.ok(pg_temp.st('q3') = 'expired', 'window expires');

-- Timed
set local role authenticated;
select public.set_rule_unlock_policy(pg_temp.v('r1'), 'timed', 60);
select pg_temp.fails($q$select public.create_unlock_request(pg_temp.v('r1'), pg_temp.v('laptop'))$q$,
  '55000', 'timed lock holds');
select pg_temp.fails($q$select public.set_rule_unlock_policy(pg_temp.v('r1'), 'flexible')$q$,
  '55000', 'running timed lock cannot be weakened');
reset role;
update public.blocking_rules set locked_until = now() - interval '1 second' where id = pg_temp.v('r1');
set local role authenticated;
select pg_temp.keep('q4', public.create_unlock_request(pg_temp.v('r1'), pg_temp.v('laptop')));
select pg_temp.ok(pg_temp.st('q4') = 'approved', 'unlockable after the timed lock');
select public.revoke_unlock(pg_temp.v('q4'));

-- Accountability
select pg_temp.keep('q5', public.create_unlock_request(pg_temp.v('r2'), pg_temp.v('laptop'), p_reason_code => 'study'));
select pg_temp.ok(pg_temp.st('q5') = 'pending', 'accountability waits for the partner');
select pg_temp.fails($q$select public.decide_unlock_request(pg_temp.v('q5'), true)$q$, '42501', 'self-approval denied');
select pg_temp.fails($q$select public.complete_unlock_cooldown(pg_temp.v('q5'))$q$, '22023', 'pending cannot skip approval');
select pg_temp.login(pg_temp.v('c'));
select pg_temp.fails($q$select public.decide_unlock_request(pg_temp.v('q5'), true)$q$, '42501', 'outsider denied');
select pg_temp.ok((select count(*) = 0 from public.unlock_requests)
  and (select count(*) = 0 from public.unlock_decisions)
  and (select count(*) = 0 from public.list_unlock_requests_for_approval()), 'cross-user: requests hidden');
select pg_temp.login(pg_temp.v('a'));
select pg_temp.fails($q$select public.decide_unlock_request(pg_temp.v('q5'), true)$q$,
  '42501', 'family owner is not the partner for a personal rule');
select pg_temp.ok((select count(*) = 0 from public.unlock_requests), 'family owner cannot read member requests');
select pg_temp.login(pg_temp.v('d'));
select pg_temp.ok((select count(*) = 1 from public.list_unlock_requests_for_approval()), 'partner sees assigned request');
select pg_temp.ok((select count(*) = 0 from public.unlock_requests), 'partner has no table access to requests');
select pg_temp.ok(public.decide_unlock_request(pg_temp.v('q5'), true) = 'approved', 'partner approves');
select pg_temp.fails($q$select public.decide_unlock_request(pg_temp.v('q5'), false)$q$, '22023', 'no second decision');
select pg_temp.login(pg_temp.v('b'));
select pg_temp.ok((select count(*) = 2 from public.unlock_decisions where request_id = pg_temp.v('q5')),
  'history has requested and approved');
select public.revoke_unlock(pg_temp.v('q5'));
select pg_temp.keep('q6', public.create_unlock_request(pg_temp.v('r2'), pg_temp.v('laptop')));
select pg_temp.login(pg_temp.v('d'));
select pg_temp.ok(public.decide_unlock_request(pg_temp.v('q6'), false, 'work') = 'rejected', 'partner rejects');
reset role;
select pg_temp.ok((select count(*) = 1 from public.unlock_decisions where request_id = pg_temp.v('q6')
  and decision = 'rejected' and reason_code = 'work' and actor_user_id = pg_temp.v('d')), 'decision actor and reason');
select pg_temp.fails($q$update public.unlock_decisions set decision = 'approved'$q$, '42501', 'decisions cannot change');
select pg_temp.fails($q$delete from public.unlock_decisions$q$, '42501', 'decisions cannot be deleted');
select pg_temp.fails($q$truncate public.unlock_decisions$q$, '42501', 'decisions cannot be truncated');
select pg_temp.fails($q$delete from public.unlock_requests where id = pg_temp.v('q6')$q$, '42501', 'history kept');

-- Pending expiry, then revoked partner
set local role authenticated;
select pg_temp.login(pg_temp.v('b'));
select pg_temp.keep('q7', public.create_unlock_request(pg_temp.v('r2'), pg_temp.v('laptop')));
reset role;
select pg_temp.age('q7', '25 hours');
set local role authenticated;
select pg_temp.login(pg_temp.v('d'));
select pg_temp.ok(public.decide_unlock_request(pg_temp.v('q7'), true) = 'expired', 'late approval expires');
select pg_temp.login(pg_temp.v('b'));
select pg_temp.keep('q8', public.create_unlock_request(pg_temp.v('r2'), pg_temp.v('laptop')));
select pg_temp.login(pg_temp.v('d'));
select public.revoke_accountability_partner(pg_temp.v('p1'));
select pg_temp.ok(pg_temp.st('q8') = 'cancelled', 'revoking the partnership cancels pending requests');
select pg_temp.fails($q$select public.decide_unlock_request(pg_temp.v('q8'), true)$q$, '42501', 'inactive partner denied');
select pg_temp.login(pg_temp.v('b'));
select pg_temp.fails($q$select public.create_unlock_request(pg_temp.v('r2'), pg_temp.v('laptop'))$q$,
  '22023', 'no active partner left');

-- A family rule needs a partner who manages the family
select pg_temp.keep('p2', public.invite_accountability_partner(sha256(convert_to('acc-2','UTF8'))));
select pg_temp.login(pg_temp.v('d'));
select public.accept_accountability_invitation('acc-2');
select pg_temp.login(pg_temp.v('a'));
select public.set_rule_unlock_policy(pg_temp.v('frule'), 'accountability');
select pg_temp.login(pg_temp.v('b'));
select pg_temp.fails($q$select public.set_rule_unlock_policy(pg_temp.v('frule'), 'flexible')$q$,
  '42501', 'member cannot weaken a family rule');
select pg_temp.fails($q$select public.create_unlock_request(pg_temp.v('frule'), pg_temp.v('phone'))$q$,
  '22023', 'outside partner cannot approve family rules');

-- Family emergency needs owner/admin; daily limit
select pg_temp.keep('e1', public.create_unlock_request(pg_temp.v('frule'), pg_temp.v('phone'), 'emergency'));
select pg_temp.ok(pg_temp.st('e1') = 'pending', 'member emergency waits for approval');
select pg_temp.fails($q$select public.decide_unlock_request(pg_temp.v('e1'), true)$q$, '42501', 'member cannot self-approve');
select pg_temp.login(pg_temp.v('d'));
select pg_temp.fails($q$select public.decide_unlock_request(pg_temp.v('e1'), true)$q$, '42501', 'partner cannot approve family emergency');
select pg_temp.login(pg_temp.v('a'));
select pg_temp.ok((select count(*) = 1 from public.list_unlock_requests_for_approval()), 'owner sees family request');
select pg_temp.ok(public.decide_unlock_request(pg_temp.v('e1'), false) = 'rejected', 'owner rejects');
select pg_temp.login(pg_temp.v('b'));
select pg_temp.keep('e2', public.create_unlock_request(pg_temp.v('frule'), pg_temp.v('phone'), 'emergency'));
select pg_temp.login(pg_temp.v('a'));
select pg_temp.ok(public.decide_unlock_request(pg_temp.v('e2'), true) = 'approved', 'rejected one did not use the slot');
select public.revoke_unlock(pg_temp.v('e2'));
select pg_temp.login(pg_temp.v('b'));
select pg_temp.fails($q$select public.create_unlock_request(pg_temp.v('r1'), pg_temp.v('laptop'), 'emergency')$q$,
  '23514', 'one emergency per day, even after revoke');
reset role;
select pg_temp.age('e2', '1 day');
set local role authenticated;
select pg_temp.keep('e3', public.create_unlock_request(pg_temp.v('r1'), pg_temp.v('laptop'), 'emergency'));
select pg_temp.ok(pg_temp.st('e3') = 'approved', 'personal emergency next day');
reset role;
select pg_temp.ok((select unlock_expires_at = now() + interval '15 minutes' and window_minutes = 15
  from public.unlock_requests where id = pg_temp.v('e3')), 'emergency window is 15 minutes');
select pg_temp.fails($q$insert into public.unlock_requests (requester_id, rule_id, device_id, request_type, mode,
  status, window_minutes, emergency_day, approved_at, unlock_expires_at)
  values (pg_temp.v('b'), gen_random_uuid(), gen_random_uuid(), 'emergency', 'emergency', 'approved', 15,
  (now() at time zone 'UTC')::date, now(), now())$q$, '23505', 'index enforces daily limit');

-- Rule changes end open requests
set local role authenticated;
select public.update_blocking_rule(pg_temp.v('r1'), p_is_enabled => false);
select pg_temp.ok(pg_temp.st('e3') = 'revoked', 'disabling a rule ends its unlock');
select public.update_blocking_rule(pg_temp.v('r1'), p_is_enabled => true);
select public.set_rule_unlock_policy(pg_temp.v('r2'), 'cooldown');
select pg_temp.keep('q9', public.create_unlock_request(pg_temp.v('r2'), pg_temp.v('laptop')));
select public.delete_blocking_rule(pg_temp.v('r2'));
select pg_temp.ok(pg_temp.st('q9') = 'cancelled', 'deleting a rule cancels requests, history stays');

-- Activity ingestion and aggregates
reset role;
set local role service_role;
select public.issue_device_credential(pg_temp.v('laptop'), sha256(convert_to('sec-l','UTF8')));
select public.issue_device_credential(pg_temp.v('phone'), sha256(convert_to('sec-p','UTF8')));
select set_config('t.batch', jsonb_build_array(
  jsonb_build_object('client_event_id','10000000-0000-0000-0000-000000000001','event_type','block_attempt',
    'event_code','blocked','rule_id',pg_temp.v('r1'),'domain','video.test.invalid'),
  jsonb_build_object('client_event_id','10000000-0000-0000-0000-000000000002','event_type','block_attempt',
    'event_code','blocked','rule_id',pg_temp.v('r1'),'domain','unrelated.test.invalid'),
  jsonb_build_object('client_event_id','10000000-0000-0000-0000-000000000003','event_type','block_attempt',
    'event_code','blocked','rule_id',gen_random_uuid()))::text, true);
select pg_temp.ok(public.ingest_device_activity(sha256(convert_to('sec-l','UTF8')),
  current_setting('t.batch')::jsonb) = 2, 'unassigned rule skipped');
select pg_temp.ok(public.ingest_device_activity(sha256(convert_to('sec-l','UTF8')),
  current_setting('t.batch')::jsonb) = 0, 'replay is idempotent');
select pg_temp.ok(public.ingest_device_activity(sha256(convert_to('sec-p','UTF8')), jsonb_build_array(
  jsonb_build_object('client_event_id',gen_random_uuid(),'event_type','block_attempt','event_code','blocked',
    'rule_id',pg_temp.v('frule'),'domain','games.test.invalid'))) = 1, 'family device event stored');
select pg_temp.fails($q$select public.ingest_device_activity(sha256(convert_to('sec-l','UTF8')),
  '[{"url":"https://x.test/a"}]')$q$, '22023', 'unknown keys such as url refused');
select pg_temp.fails($q$select public.ingest_device_activity(sha256(convert_to('sec-l','UTF8')),
  jsonb_build_array(jsonb_build_object('client_event_id',gen_random_uuid(),'event_type','block_attempt',
  'event_code','blocked','rule_id',pg_temp.v('r1'),'domain','video.test.invalid/watch')))$q$,
  '22023', 'paths refused');
select pg_temp.fails($q$select public.ingest_device_activity('\x00', '[]')$q$, '42501', 'bad device secret');
select pg_temp.drain();
reset role;
select pg_temp.ok((select count(*) = 1 from public.activity_logs where domain = 'video.test.invalid')
  and not exists (select 1 from public.activity_logs where domain = 'unrelated.test.invalid'), 'only matched domains');
select set_config('t.ver', version::text, true), set_config('t.sum', encode(checksum,'hex'), true)
  from public.enforcement_policies where device_id = pg_temp.v('laptop') order by version desc limit 1;
set local role service_role;
select public.report_device_sync(sha256(convert_to('sec-l','UTF8')), 1, current_setting('t.ver')::bigint,
  current_setting('t.sum'), 'applied');
reset role;
select pg_temp.ok((select count(*) = 1 from public.activity_logs where event_code = 'sync.applied'), 'sync logged');
select pg_temp.ok((select sum(blocked_attempts) = 2 from public.daily_usage_stats
  where user_id = pg_temp.v('b') and family_id is null), 'personal totals rolled up');
select pg_temp.ok((select count(distinct event_type) = 6 from public.activity_logs where user_id = pg_temp.v('b')
  and event_type in ('block_attempt','rule_change','unlock','device_registration','device_sync','security')),
  'activity covers event families');
select pg_temp.ok(exists (select 1 from private.audit_events where event_type = 'unlock.approved')
  and exists (select 1 from private.audit_events where event_type = 'accountability.accepted'), 'audit coverage');
select pg_temp.fails($q$delete from private.audit_events$q$, '42501', 'audit still append-only');

set local role authenticated;
select pg_temp.login(pg_temp.v('a'));
select pg_temp.ok((select count(*) = 0 from public.activity_logs where user_id = pg_temp.v('b'))
  and (select count(*) = 0 from public.daily_usage_stats where user_id = pg_temp.v('b')),
  'family owner sees no member detail');
select pg_temp.ok((select blocked_attempts = 1 from public.get_family_usage_summary(
  pg_temp.v('fam'), current_date - 1, current_date + 1) where user_id = pg_temp.v('b')),
  'aggregate has family-scope numbers only');
select pg_temp.fails($q$insert into public.activity_logs (user_id, event_type, event_code)
  values (pg_temp.v('a'), 'security', 'x')$q$, '42501', 'no direct log insert');
select pg_temp.fails($q$select public.ingest_device_activity('\x00', '[]')$q$, '42501', 'client cannot ingest');
select pg_temp.login(pg_temp.v('b'));
select pg_temp.fails($q$select * from public.get_family_usage_summary(pg_temp.v('fam'), current_date, current_date)$q$,
  '42501', 'member cannot read aggregates');
select pg_temp.login(pg_temp.v('c'));
select pg_temp.fails($q$select * from public.get_family_usage_summary(pg_temp.v('fam'), current_date, current_date)$q$,
  '42501', 'cross-family aggregates denied');
select pg_temp.ok((select count(*) = 0 from public.activity_logs where user_id <> pg_temp.v('c')), 'cross-user logs hidden');
set local role anon;
select pg_temp.fails($q$select * from public.unlock_requests$q$, '42501', 'anon cannot read requests');
select pg_temp.fails($q$select * from public.activity_logs$q$, '42501', 'anon cannot read activity');

-- Exhaustive state machine: every (from, to) pair
reset role;
do $$
declare
  s text[] := array['pending','cooling_down','approved','rejected','expired','cancelled','revoked'];
  allowed text[] := array['pending>approved','pending>rejected','pending>cancelled','pending>expired',
    'cooling_down>approved','cooling_down>cancelled','cooling_down>expired','cooling_down>revoked',
    'approved>expired','approved>revoked'];
  f text; t text; v uuid; initial text; worked boolean; bad text := '';
begin
  foreach f in array s loop
    foreach t in array s loop
      initial := case f when 'rejected' then 'pending' when 'expired' then 'pending'
        when 'cancelled' then 'pending' when 'revoked' then 'approved' else f end;
      insert into public.unlock_requests (requester_id, rule_id, device_id, mode, status, window_minutes,
        available_at, approved_at, unlock_expires_at)
      values (pg_temp.v('b'), gen_random_uuid(), gen_random_uuid(), 'cooldown', initial, 15,
        now() - interval '1 minute', now(), now() + interval '15 minutes') returning id into v;
      if initial <> f then update public.unlock_requests set status = f where id = v; end if;
      worked := true;
      begin
        if f = t then
          update public.unlock_requests set status = t, closed_at = now() where id = v;
        else
          update public.unlock_requests set status = t where id = v;
        end if;
      exception when check_violation then worked := false;
      end;
      if worked <> ((f || '>' || t) = any (allowed)) then bad := bad || ' ' || f || '>' || t; end if;
    end loop;
  end loop;
  perform pg_temp.ok(bad = '', 'all valid and invalid transitions:' || bad);
end $$;

-- Account deletion cascades cleanly
delete from auth.users where id = pg_temp.v('b');
set constraints all immediate;
select pg_temp.ok(not exists (select 1 from public.unlock_requests where requester_id = pg_temp.v('b'))
  and not exists (select 1 from public.unlock_decisions d
        where not exists (select 1 from public.unlock_requests r where r.id = d.request_id))
  and not exists (select 1 from public.activity_logs where user_id = pg_temp.v('b'))
  and not exists (select 1 from public.daily_usage_stats where user_id = pg_temp.v('b'))
  and not exists (select 1 from public.accountability_partners where user_id = pg_temp.v('b')),
  'account deletion removes phase 4 data');

rollback;

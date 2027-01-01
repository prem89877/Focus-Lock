-- Run after all migrations, on a DISPOSABLE database only: psql -v ON_ERROR_STOP=1 -f 003_phase3_tests.sql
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
create function pg_temp.fails(q text, code text, m text) returns void language plpgsql as
$$ declare got text := 'none';
begin
  begin execute q; exception when others then got := sqlstate; end;
  perform pg_temp.ok(got = code, m || ' (expected ' || code || ', got ' || got || ')');
end $$;
create function pg_temp.v(k text) returns uuid language sql stable as
$$ select current_setting('t.' || k)::uuid $$;
-- Claims every due job and publishes it, as the trusted worker would.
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
create function pg_temp.sum(p_version bigint, p_device uuid) returns text language sql stable as
$$ select encode(checksum, 'hex') from public.enforcement_policies where device_id = p_device and version = p_version $$;
grant execute on function pg_temp.login(uuid), pg_temp.ok(boolean,text), pg_temp.fails(text,text,text),
  pg_temp.v(text), pg_temp.drain(), pg_temp.sum(bigint,uuid) to authenticated, service_role, anon;

-- A=family owner, B=member, C=outsider
insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data) values
 ('00000000-0000-0000-0000-00000000000a','a@test.invalid',now(),'{}'),
 ('00000000-0000-0000-0000-00000000000b','b@test.invalid',now(),'{}'),
 ('00000000-0000-0000-0000-00000000000c','c@test.invalid',now(),'{}');

set local role authenticated;
select pg_temp.login('00000000-0000-0000-0000-00000000000a');
select set_config('t.fam', public.create_family('Fam A')::text, true);
select public.create_family_invitation(pg_temp.v('fam'), sha256(convert_to('tok-b','UTF8')));
select pg_temp.login('00000000-0000-0000-0000-00000000000b');
select public.accept_family_invitation('tok-b');
select set_config('t.bphone', public.register_device('android','B phone')::text, true);
select set_config('t.blap', public.register_device('windows','B laptop')::text, true);
select set_config('t.rule', public.create_blocking_rule('B rule')::text, true);
select public.add_rule_target(pg_temp.v('rule'), 'domain', p_domain => 'video.test.invalid');
reset role;

select pg_temp.ok((select count(*) = 2 from private.policy_generation_jobs where status = 'pending'),
  'new devices enqueue one job each');
select pg_temp.ok((select count(*) = 2 from public.device_sync_states where status = 'pending'), 'sync states created');

set local role authenticated;
select public.assign_rule_to_device(pg_temp.v('rule'), pg_temp.v('blap'));
select public.add_rule_schedule(pg_temp.v('rule'), array[1]::smallint[], '22:00', '06:00', 'Asia/Kolkata');
reset role;
select pg_temp.ok((select count(*) = 2 from private.policy_generation_jobs),
  'repeated mutations deduplicate into the pending job');
select pg_temp.ok((select source = 'rule_schedules' and source_rule_id = pg_temp.v('rule')
  from private.policy_generation_jobs where device_id = pg_temp.v('blap')), 'job records the source change');

-- Worker authorization
set local role authenticated;
select pg_temp.fails($q$select * from public.claim_policy_jobs('x')$q$, '42501', 'client cannot claim jobs');
select pg_temp.fails($q$select public.complete_policy_job(gen_random_uuid(), gen_random_uuid(), '{}', 'x')$q$,
  '42501', 'client cannot publish');
select pg_temp.fails($q$select public.reconcile_policy_jobs()$q$, '42501', 'client cannot reconcile');
select pg_temp.fails($q$select * from private.policy_generation_jobs$q$, '42501', 'client cannot read outbox');
set local role anon;
select pg_temp.fails($q$select * from public.enforcement_policies$q$, '42501', 'anon cannot read policies');
select pg_temp.fails($q$select * from public.fetch_device_policy('\x00')$q$, '42501', 'anon cannot fetch');

set local role service_role;
select pg_temp.ok(pg_temp.drain() = 2, 'worker publishes both devices');
select pg_temp.ok(pg_temp.drain() = 0, 'nothing left to claim');
reset role;
select pg_temp.ok((select document #>> '{rules,0,domains,0}' = 'video.test.invalid'
   and document #>> '{rules,0,schedules,0,timezone}' = 'Asia/Kolkata' and document -> 'expires_at' = 'null'
   and checksum = sha256(convert_to(document::text,'UTF8'))
  from public.enforcement_policies where device_id = pg_temp.v('blap')), 'document content and checksum');

-- Idempotent completion, unchanged content, wrong token
set local role service_role;
select pg_temp.ok(public.reconcile_policy_jobs(true) = 0, 'reconcile skips built devices');
select pg_temp.ok(public.reconcile_policy_jobs(false) = 2, 'full reconcile queues all devices');
select set_config('t.job', job_id::text, true), set_config('t.tok', claim_token::text, true)
  from public.claim_policy_jobs('w', 1);
select pg_temp.fails($q$select public.complete_policy_job(pg_temp.v('job'), gen_random_uuid(), '{}', 'x')$q$,
  '42501', 'wrong claim token rejected');
select pg_temp.fails($q$select public.complete_policy_job(pg_temp.v('job'), pg_temp.v('tok'), '{}', 'x')$q$,
  '22023', 'malformed document rejected');
select set_config('t.doc', public.get_policy_build_input(pg_temp.v('job'), pg_temp.v('tok'))::text, true);
select set_config('t.p1', public.complete_policy_job(pg_temp.v('job'), pg_temp.v('tok'),
  current_setting('t.doc')::jsonb, 'test-1')::text, true);
select pg_temp.ok(public.complete_policy_job(pg_temp.v('job'), pg_temp.v('tok'),
  current_setting('t.doc')::jsonb, 'test-1') = pg_temp.v('p1'), 'completion is idempotent');
select pg_temp.drain();
select pg_temp.ok((select count(*) = 2 from public.enforcement_policies), 'unchanged content makes no new version');

-- Retry, backoff, stale lease, terminal failure
select public.reconcile_policy_jobs(false);
select set_config('t.job', job_id::text, true), set_config('t.tok', claim_token::text, true)
  from public.claim_policy_jobs('w', 1);
select pg_temp.ok(public.fail_policy_job(pg_temp.v('job'), pg_temp.v('tok'), 'compile_error') = 'pending', 'failed job retries');
select pg_temp.fails($q$select public.fail_policy_job(pg_temp.v('job'), pg_temp.v('tok'), 'x')$q$,
  '42501', 'released claim cannot be reused');
reset role;
select pg_temp.ok((select next_attempt_at > now() and attempts = 1 from private.policy_generation_jobs
  where id = pg_temp.v('job')), 'backoff scheduled');
update private.policy_generation_jobs set next_attempt_at = now() where id = pg_temp.v('job');
set local role service_role;
select pg_temp.ok((select count(*) = 2 from public.claim_policy_jobs('w', 10)), 'retried and waiting jobs claimed');
reset role;
update private.policy_generation_jobs set lease_expires_at = now() - interval '1 second' where status = 'processing';
set local role service_role;
select pg_temp.fails($q$select public.get_policy_build_input(id, claim_token) from private.policy_generation_jobs
  where status = 'processing' limit 1$q$, '42501', 'expired lease rejected');
select public.claim_policy_jobs('w2', 1);
reset role;
select pg_temp.ok((select count(*) = 2 from private.policy_generation_jobs
  where status = 'pending' and error_code = 'lease_expired'), 'stale jobs return to the queue');
update private.policy_generation_jobs set next_attempt_at = now(), max_attempts = attempts + 1 where status = 'pending';
set local role service_role;
select public.fail_policy_job(job_id, claim_token, 'boom') from public.claim_policy_jobs('w', 10);
select pg_temp.ok((select job_count = 2 from public.get_policy_job_health() where status = 'failed'), 'failure observable');
select public.retry_failed_policy_job(id) from private.policy_generation_jobs where status = 'failed';
select pg_temp.ok(pg_temp.drain() = 2, 'failed jobs can be retried');

-- A change while a job is running creates a second job, so no update is lost
select public.reconcile_policy_jobs(false);
select set_config('t.n', (select count(*) from public.claim_policy_jobs('w', 10))::text, true);
set local role authenticated;
select public.add_rule_target(pg_temp.v('rule'), 'domain', p_domain => 'games.test.invalid');
reset role;
select pg_temp.ok((select count(*) = 1 from private.policy_generation_jobs
  where device_id = pg_temp.v('blap') and status = 'pending'), 'new job while one is running');
set local role service_role;
select pg_temp.ok((select count(*) = 0 from public.claim_policy_jobs('w3', 10)), 'one running job per device');
select public.complete_policy_job(id, claim_token, public.get_policy_build_input(id, claim_token), 'test-1')
  from private.policy_generation_jobs where status = 'processing';
select pg_temp.drain();
select pg_temp.ok((select max(version) = 2 and count(*) = 2 from public.enforcement_policies
  where device_id = pg_temp.v('blap')), 'version increases monotonically');

-- Immutability and monotonic versions
select pg_temp.fails($q$update public.enforcement_policies set compiler_version = 'x'$q$, '42501', 'server cannot update');
select pg_temp.fails($q$delete from public.enforcement_policies$q$, '42501', 'server cannot delete');
reset role;
select pg_temp.fails($q$update public.enforcement_policies set compiler_version = 'x'$q$, '42501', 'owner update blocked');
select pg_temp.fails($q$delete from public.enforcement_policies$q$, '42501', 'owner delete blocked');
select pg_temp.fails($q$insert into public.enforcement_policies
  (device_id, scope_type, scope_id, version, document, checksum, compiler_version)
  values (pg_temp.v('blap'), 'user', '00000000-0000-0000-0000-00000000000b', 9, '{}', '', 'x')$q$,
  '23514', 'version gap rejected');

-- Outbox atomicity: rolled back change leaves no job
savepoint atom;
set local role authenticated;
select public.update_blocking_rule(pg_temp.v('rule'), p_name => 'renamed');
reset role;
select pg_temp.ok((select count(*) = 1 from private.policy_generation_jobs where status = 'pending'), 'job in same transaction');
rollback to savepoint atom;
select pg_temp.ok((select count(*) = 0 from private.policy_generation_jobs where status = 'pending'), 'rollback removes job');

-- Device reports
set local role service_role;
select public.issue_device_credential(pg_temp.v('blap'), sha256(convert_to('secret-lap','UTF8')));
select pg_temp.ok((select version = 2 and checksum_hex = encode(sha256(convert_to(document_text,'UTF8')),'hex')
  from public.fetch_device_policy(sha256(convert_to('secret-lap','UTF8')))), 'device fetches latest policy');
select pg_temp.ok((select applied_version = 0 and status = 'pending' and last_delivered_at is not null
  from public.device_sync_states where device_id = pg_temp.v('blap')), 'delivery is not confirmation');
select pg_temp.fails($q$select public.report_device_sync(sha256('bad'), 1, 2, '00', 'applied')$q$,
  '42501', 'unknown credential rejected');
select pg_temp.fails($q$select public.report_device_sync(sha256(convert_to('secret-lap','UTF8')), 1, 2, '00', 'applied')$q$,
  '22023', 'wrong checksum rejected');
select pg_temp.ok(public.report_device_sync(sha256(convert_to('secret-lap','UTF8')), 5, 2,
  pg_temp.sum(2, pg_temp.v('blap')), 'applied') = 'applied', 'valid report applied');
select pg_temp.fails($q$select public.report_device_sync(sha256(convert_to('secret-lap','UTF8')), 5, 2,
  pg_temp.sum(2, pg_temp.v('blap')), 'applied')$q$, '22023', 'replayed report rejected');
select pg_temp.fails($q$select public.report_device_sync(sha256(convert_to('secret-lap','UTF8')), 6, 1,
  pg_temp.sum(1, pg_temp.v('blap')), 'applied')$q$, '22023', 'older version rejected');
select pg_temp.fails($q$select public.report_device_sync(sha256(convert_to('secret-lap','UTF8')), 7, 99,
  '00', 'applied')$q$, '22023', 'future version rejected');
select public.reset_device_sync_state(pg_temp.v('blap'));
select pg_temp.ok(public.report_device_sync(sha256(convert_to('secret-lap','UTF8')), 1, 1,
  pg_temp.sum(1, pg_temp.v('blap')), 'failed', 'no_permission') = 'pending', 'recovery allows restart');
select public.revoke_device_credentials(pg_temp.v('blap'));
select pg_temp.fails($q$select * from public.fetch_device_policy(sha256(convert_to('secret-lap','UTF8')))$q$,
  '42501', 'revoked credential rejected');

-- Reads: own, cross-user, family owner on personal policy
set local role authenticated;
select pg_temp.login('00000000-0000-0000-0000-00000000000b');
select pg_temp.ok((select count(*) = 3 from public.enforcement_policies), 'user reads own policies');
select pg_temp.fails($q$update public.device_sync_states set applied_version = 9$q$, '42501', 'no direct state write');
select pg_temp.fails($q$insert into public.enforcement_policies (device_id) values (gen_random_uuid())$q$,
  '42501', 'no direct policy insert');
select pg_temp.login('00000000-0000-0000-0000-00000000000c');
select pg_temp.ok((select count(*) = 0 from public.enforcement_policies)
  and (select count(*) = 0 from public.device_sync_states), 'cross-user hidden');
select pg_temp.login('00000000-0000-0000-0000-00000000000a');
select pg_temp.ok((select count(*) = 0 from public.enforcement_policies), 'owner cannot read personal policies');

-- Scope change: old personal policy is not delivered and stays private
select pg_temp.login('00000000-0000-0000-0000-00000000000b');
select public.request_device_family_assignment(pg_temp.v('bphone'), pg_temp.v('fam'));
select pg_temp.login('00000000-0000-0000-0000-00000000000a');
select public.decide_device_family_request(pg_temp.v('bphone'), true);
set local role service_role;
select public.issue_device_credential(pg_temp.v('bphone'), sha256(convert_to('secret-ph','UTF8')));
select pg_temp.ok((select count(*) = 0 from public.fetch_device_policy(sha256(convert_to('secret-ph','UTF8')))),
  'old scope policy not delivered');
select pg_temp.drain();
set local role authenticated;
select pg_temp.ok((select count(*) = 1 and bool_and(scope_type = 'family') from public.enforcement_policies),
  'owner sees only the family policy');

-- Cross-family isolation
set local role authenticated;
select pg_temp.login('00000000-0000-0000-0000-00000000000c');
select public.create_family('Fam C');
select pg_temp.ok((select count(*) = 0 from public.enforcement_policies)
  and (select count(*) = 0 from public.device_sync_states), 'cross-family hidden');

-- Category change reaches assigned devices
reset role;
insert into public.blocking_categories (id, code, name)
values ('10000000-0000-0000-0000-000000000001','test_social','Test social');
set local role authenticated;
select pg_temp.login('00000000-0000-0000-0000-00000000000b');
select public.add_rule_target(pg_temp.v('rule'), 'category', p_category_id => '10000000-0000-0000-0000-000000000001');
set local role service_role;
select pg_temp.drain();
insert into public.category_entries (category_id, entry_type, domain)
values ('10000000-0000-0000-0000-000000000001','domain','social.test.invalid');
select pg_temp.ok(pg_temp.drain() = 1, 'category entry change queues a build');

-- Deleting a rule queues a rebuild for every device it was assigned to
savepoint rule_delete;
set local role authenticated;
select pg_temp.login('00000000-0000-0000-0000-00000000000b');
select public.delete_blocking_rule(pg_temp.v('rule'));
reset role;
select pg_temp.ok((select count(*) = 1 from private.policy_generation_jobs
  where status = 'pending' and device_id = pg_temp.v('blap')), 'rule deletion queues a build');
rollback to savepoint rule_delete;

-- Staleness, revocation, removal
set local role authenticated;
select public.update_blocking_rule(pg_temp.v('rule'), p_is_enabled => false);
set local role service_role;
select pg_temp.drain();
reset role;
update public.device_sync_states set target_set_at = now() - interval '2 days' where device_id = pg_temp.v('blap');
set local role service_role;
select pg_temp.ok(public.mark_stale_device_syncs() = 1, 'old unconfirmed target marked stale');
set local role authenticated;
select public.add_rule_schedule(pg_temp.v('rule'), array[2]::smallint[], '09:00', '10:00', 'UTC');
select public.revoke_device(pg_temp.v('blap'));
reset role;
select pg_temp.ok((select status = 'revoked' and revoked_at is not null from public.device_sync_states
  where device_id = pg_temp.v('blap')), 'revoked state recorded');
select pg_temp.ok(not exists (select 1 from private.policy_generation_jobs
  where device_id = pg_temp.v('blap') and status in ('pending','processing')), 'revocation cancels jobs');
select pg_temp.fails($q$select public.reset_device_sync_state(pg_temp.v('blap'))$q$, '22023', 'revoked device cannot reset');

delete from auth.users where id = '00000000-0000-0000-0000-00000000000b';
set constraints all immediate;
select pg_temp.ok(not exists (select 1 from public.enforcement_policies
   where device_id in (pg_temp.v('blap'), pg_temp.v('bphone')))
  and not exists (select 1 from public.device_sync_states where device_id = pg_temp.v('bphone'))
  and not exists (select 1 from private.policy_generation_jobs where device_id = pg_temp.v('bphone')),
  'account deletion removes device policies, states and jobs');

rollback;

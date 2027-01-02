-- Run after all migrations, on a DISPOSABLE database only:
--   psql -v ON_ERROR_STOP=1 -f 006_activity_retention_tests.sql
-- Everything is rolled back. Covers the individual-user flow end to end, aggregation across days,
-- isolation between unrelated users, and the boundaries of the 90-day purge.
begin;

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
grant execute on function pg_temp.login(uuid), pg_temp.ok(boolean,text), pg_temp.fails(text,text,text),
  pg_temp.v(text), pg_temp.keep(text,uuid), pg_temp.drain() to authenticated, service_role, anon;

insert into auth.users (id, email, email_confirmed_at) values
 ('00000000-0000-0000-0000-0000000000e1','e1@test.invalid',now()),
 ('00000000-0000-0000-0000-0000000000e2','e2@test.invalid',now());
select pg_temp.keep('a','00000000-0000-0000-0000-0000000000e1'),
       pg_temp.keep('x','00000000-0000-0000-0000-0000000000e2');
select pg_temp.ok((select count(*) = 2 from public.profiles
  where id in (pg_temp.v('a'), pg_temp.v('x'))), 'profiles are provisioned');

-- Individual flow: device, rule, assignment, policy, acknowledgement, activity, statistics
set local role authenticated;
select pg_temp.login(pg_temp.v('a'));
select pg_temp.keep('dev', public.register_device('windows','A laptop'));
select pg_temp.keep('rule', public.create_blocking_rule('Focus'));
select public.add_rule_target(pg_temp.v('rule'), 'domain', p_domain => 'video.test.invalid');
select public.assign_rule_to_device(pg_temp.v('rule'), pg_temp.v('dev'));
reset role;
set local role service_role;
select public.issue_device_credential(pg_temp.v('dev'), sha256(convert_to('sec-a','UTF8')));
select pg_temp.ok(pg_temp.drain() >= 1, 'policy generated');
reset role;
select set_config('t.ver', version::text, true), set_config('t.sum', encode(checksum,'hex'), true)
  from public.enforcement_policies where device_id = pg_temp.v('dev') order by version desc limit 1;
set local role service_role;
select public.report_device_sync(sha256(convert_to('sec-a','UTF8')), 1, current_setting('t.ver')::bigint,
  current_setting('t.sum'), 'applied');
select pg_temp.ok((select count(*) = 0 from public.daily_usage_stats where user_id = pg_temp.v('a')),
  'policy delivery and acknowledgement are not counted as blocks');
select set_config('t.event', jsonb_build_array(jsonb_build_object(
  'client_event_id','20000000-0000-0000-0000-000000000001','event_type','block_attempt',
  'event_code','blocked','rule_id',pg_temp.v('rule'),'domain','video.test.invalid'))::text, true);
select pg_temp.ok(public.ingest_device_activity(sha256(convert_to('sec-a','UTF8')),
  current_setting('t.event')::jsonb) = 1, 'block attempt stored');
select pg_temp.ok(public.ingest_device_activity(sha256(convert_to('sec-a','UTF8')),
  current_setting('t.event')::jsonb) = 0, 'repeated report is not counted twice');
reset role;

set local role authenticated;
select pg_temp.login(pg_temp.v('a'));
select pg_temp.ok((select sum(blocked_attempts) = 1 from public.daily_usage_stats), 'daily total');
select pg_temp.ok((select count(*) >= 4 from public.activity_logs), 'workflow is logged');
select pg_temp.fails($q$update public.activity_logs set event_code = 'x'$q$, '42501', 'user cannot edit logs');
select pg_temp.fails($q$delete from public.activity_logs$q$, '42501', 'user cannot delete logs');
select pg_temp.fails($q$delete from public.daily_usage_stats$q$, '42501', 'user cannot delete statistics');
select pg_temp.fails($q$select public.purge_expired_activity()$q$, '42501', 'user cannot run retention');
select pg_temp.login(pg_temp.v('x'));
select pg_temp.ok((select count(*) = 0 from public.activity_logs where user_id = pg_temp.v('a'))
  and (select count(*) = 0 from public.daily_usage_stats)
  and (select count(*) = 0 from public.devices where id = pg_temp.v('dev')), 'unrelated user sees nothing');
select pg_temp.fails($q$select public.assign_rule_to_device(pg_temp.v('rule'), pg_temp.v('dev'))$q$,
  '42501', 'unrelated user cannot change the rule');

-- A record written for an earlier day is added to that day, not to today
reset role;
insert into public.activity_logs (user_id, device_id, event_type, event_code, occurred_at)
values (pg_temp.v('a'), pg_temp.v('dev'), 'block_attempt', 'blocked', now() - interval '3 days');
select pg_temp.ok((select blocked_attempts = 1 from public.daily_usage_stats
  where user_id = pg_temp.v('a') and stat_date = (now() at time zone 'UTC')::date - 3), 'earlier day bucket');

-- Retention boundaries (now() is fixed inside the transaction)
insert into public.activity_logs (user_id, device_id, event_type, event_code, occurred_at) values
 (pg_temp.v('a'), pg_temp.v('dev'), 'security', 'ret.inside', now() - interval '90 days' + interval '1 minute'),
 (pg_temp.v('a'), pg_temp.v('dev'), 'security', 'ret.old1', now() - interval '91 days'),
 (pg_temp.v('a'), pg_temp.v('dev'), 'security', 'ret.old2', now() - interval '92 days');
insert into public.daily_usage_stats (user_id, device_id, stat_date, blocked_attempts) values
 (pg_temp.v('a'), pg_temp.v('dev'), (now() at time zone 'UTC')::date - 90, 1),
 (pg_temp.v('a'), pg_temp.v('dev'), (now() at time zone 'UTC')::date - 91, 1);
select set_config('t.audit', (select count(*) from private.audit_events)::text, true);
set local role service_role;
select pg_temp.fails($q$select public.purge_expired_activity(0)$q$, '22023', 'batch size is validated');
select pg_temp.ok((public.purge_expired_activity(1) ->> 'activity_logs')::int = 1, 'one bounded batch');
reset role;
select pg_temp.ok(not exists (select 1 from public.activity_logs where event_code = 'ret.old2')
  and exists (select 1 from public.activity_logs where event_code = 'ret.old1'), 'oldest is removed first');
set local role service_role;
select public.purge_expired_activity();
select pg_temp.ok(public.purge_expired_activity() = '{"activity_logs": 0, "daily_usage_stats": 0}'::jsonb,
  'repeated run is safe');
reset role;
select pg_temp.ok(exists (select 1 from public.activity_logs where event_code = 'ret.inside')
  and not exists (select 1 from public.activity_logs where event_code = 'ret.old1'), 'log window is 90 days');
select pg_temp.ok(exists (select 1 from public.daily_usage_stats where user_id = pg_temp.v('a')
    and stat_date = (now() at time zone 'UTC')::date - 90)
  and not exists (select 1 from public.daily_usage_stats where user_id = pg_temp.v('a')
    and stat_date < (now() at time zone 'UTC')::date - 90), 'statistics window matches the function');
select pg_temp.ok((select count(*) from private.audit_events) = current_setting('t.audit')::bigint,
  'audit events are never purged');

rollback;

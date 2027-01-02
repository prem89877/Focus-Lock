-- Phase 5 end-to-end scenarios A-F at database level. Run after all migrations on a DISPOSABLE
-- database only (see scripts/db-tests.sh). Everything is rolled back. Razorpay signature checks
-- happen in the application (tests/phase4.test.ts); here only verified outcomes reach the database.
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
create function pg_temp.u(n integer) returns uuid language sql immutable as
$$ select ('00000000-0000-0000-0007-' || lpad(n::text, 12, '0'))::uuid $$;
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
create function pg_temp.unlocks(p_device uuid) returns integer language sql stable security definer as
$$ select jsonb_array_length(document -> 'unlocks') from public.enforcement_policies
    where device_id = p_device order by version desc limit 1 $$;
-- Device acknowledgement of the newest policy, with the next sequence number.
create function pg_temp.ack(p_device uuid, p_secret text) returns text language plpgsql security definer as
$$ declare p record; s bigint;
begin
  select version, encode(checksum, 'hex') as sum into p from public.enforcement_policies
   where device_id = p_device order by version desc limit 1;
  select report_sequence + 1 into s from public.device_sync_states where device_id = p_device;
  return public.report_device_sync(sha256(convert_to(p_secret, 'UTF8')), s, p.version, p.sum, 'applied');
end $$;
create function pg_temp.pay(ev text, ord text, amt bigint) returns text language sql as
$$ select public.process_payment_webhook(ev, 'payment.captured', sha256(convert_to(ev, 'UTF8')), true,
     now(), ord, 'pay_' || ord, 'captured', amt, 'INR', now() + interval '30 days') $$;
grant execute on function pg_temp.login(uuid), pg_temp.ok(boolean,text), pg_temp.fails(text,text,text),
  pg_temp.u(integer), pg_temp.v(text), pg_temp.keep(text,uuid), pg_temp.drain(), pg_temp.unlocks(uuid),
  pg_temp.ack(uuid,text), pg_temp.pay(text,text,bigint) to authenticated, service_role, anon;

-- 1 individual, 2 family owner, 3 family member, 4 partner, 5 unrelated
insert into auth.users (id, email, email_confirmed_at)
select pg_temp.u(n), 's' || n || '@test.invalid', now() from generate_series(1, 5) n;

-- Scenario A: individual user
select pg_temp.ok((select count(*) = 5 from public.profiles where id in
  (select pg_temp.u(n) from generate_series(1, 5) n)), 'A: registration creates profiles');
set local role authenticated;
select pg_temp.login(pg_temp.u(1));
select pg_temp.keep('adev', public.register_device('android', 'A phone'));
select pg_temp.keep('arule', public.create_blocking_rule('Focus'));
select public.add_rule_target(pg_temp.v('arule'), 'domain', p_domain => 'video.test.invalid');
select public.assign_rule_to_device(pg_temp.v('arule'), pg_temp.v('adev'));
set local role service_role;
select public.issue_device_credential(pg_temp.v('adev'), sha256(convert_to('s7-a', 'UTF8')));
select pg_temp.drain();
select pg_temp.ok(pg_temp.ack(pg_temp.v('adev'), 's7-a') = 'applied', 'A: policy generated and acknowledged');
select public.ingest_device_activity(sha256(convert_to('s7-a', 'UTF8')), jsonb_build_array(jsonb_build_object(
  'client_event_id', gen_random_uuid(), 'event_type', 'block_attempt', 'event_code', 'blocked',
  'rule_id', pg_temp.v('arule'), 'domain', 'video.test.invalid')));
set local role authenticated;
select pg_temp.ok((select count(*) = 1 from public.activity_logs where event_code = 'sync.applied')
  and (select sum(blocked_attempts) = 1 from public.daily_usage_stats), 'A: activity and daily analytics');

-- Scenario B: family (the Family plan is bought first; a family cannot grow without it)
select pg_temp.login(pg_temp.u(2));
select pg_temp.keep('fam', public.create_family('Family'));
set local role service_role;
select public.record_payment_order('family', null, pg_temp.v('fam'), pg_temp.u(2), 's7_f', 500, 'INR', 's7-idem-family');
select pg_temp.ok(pg_temp.pay('s7-ev-f', 's7_f', 500) = 'applied', 'B: family plan active');
set local role authenticated;
select public.create_family_invitation(pg_temp.v('fam'), sha256(convert_to('s7-inv', 'UTF8')));
select pg_temp.login(pg_temp.u(3));
select public.accept_family_invitation('s7-inv');
select pg_temp.keep('mdev', public.register_device('windows', 'Member laptop'));
select public.request_device_family_assignment(pg_temp.v('mdev'), pg_temp.v('fam'));
select pg_temp.keep('private_rule', public.create_blocking_rule('Private'));
select pg_temp.login(pg_temp.u(2));
select public.decide_device_family_request(pg_temp.v('mdev'), true);
select pg_temp.keep('frule', public.create_blocking_rule('Family rule', pg_temp.v('fam')));
select public.add_rule_target(pg_temp.v('frule'), 'domain', p_domain => 'games.test.invalid');
select public.assign_rule_to_device(pg_temp.v('frule'), pg_temp.v('mdev'));
set local role service_role;
select public.issue_device_credential(pg_temp.v('mdev'), sha256(convert_to('s7-m', 'UTF8')));
select pg_temp.drain();
select pg_temp.ok(pg_temp.ack(pg_temp.v('mdev'), 's7-m') = 'applied', 'B: family policy applied');
select public.ingest_device_activity(sha256(convert_to('s7-m', 'UTF8')), jsonb_build_array(jsonb_build_object(
  'client_event_id', gen_random_uuid(), 'event_type', 'block_attempt', 'event_code', 'blocked',
  'rule_id', pg_temp.v('frule'))));
set local role authenticated;
select pg_temp.ok((select count(*) = 0 from public.activity_logs where user_id = pg_temp.u(3))
  and (select count(*) = 0 from public.blocking_rules where id = pg_temp.v('private_rule')),
  'B: owner cannot read member activity or personal rules');
select pg_temp.ok((select blocked_attempts = 1 from public.get_family_usage_summary(pg_temp.v('fam'),
  (now() at time zone 'UTC')::date, (now() at time zone 'UTC')::date) where user_id = pg_temp.u(3)),
  'B: owner sees family totals');
select pg_temp.login(pg_temp.u(3));
select pg_temp.ok((select count(*) = 0 from public.activity_logs where user_id <> pg_temp.u(3)),
  'B: member sees only their own activity');

-- Scenario C: accountability partner approves an unlock
set local role authenticated;
select pg_temp.login(pg_temp.u(1));
select public.invite_accountability_partner(sha256(convert_to('s7-acc', 'UTF8')));
select pg_temp.login(pg_temp.u(4));
select public.accept_accountability_invitation('s7-acc');
select pg_temp.login(pg_temp.u(1));
select public.set_rule_unlock_policy(pg_temp.v('arule'), 'accountability');
select pg_temp.keep('req', public.create_unlock_request(pg_temp.v('arule'), pg_temp.v('adev')));
select pg_temp.login(pg_temp.u(4));
select pg_temp.ok(public.decide_unlock_request(pg_temp.v('req'), true) = 'approved', 'C: partner approves');
set local role service_role;
select pg_temp.drain();
select pg_temp.ok(pg_temp.unlocks(pg_temp.v('adev')) = 1, 'C: updated policy carries the unlock');
select pg_temp.ok(pg_temp.ack(pg_temp.v('adev'), 's7-a') = 'applied', 'C: device acknowledges');
set local role authenticated;
select pg_temp.login(pg_temp.u(1));
select pg_temp.ok((select count(*) = 1 from public.activity_logs where event_code = 'unlock.approved')
  and (select sum(unlocks) = 1 from public.daily_usage_stats), 'C: activity and analytics');
select public.revoke_unlock(pg_temp.v('req'));

-- Scenario D: family member's emergency unlock, approval, 15 minutes, expiry restores restrictions
select pg_temp.login(pg_temp.u(3));
select pg_temp.keep('em', public.create_unlock_request(pg_temp.v('frule'), pg_temp.v('mdev'), 'emergency'));
select pg_temp.ok((select status = 'pending' from public.unlock_requests where id = pg_temp.v('em')),
  'D: member needs owner or admin approval');
select pg_temp.login(pg_temp.u(2));
select pg_temp.ok(public.decide_unlock_request(pg_temp.v('em'), true) = 'approved', 'D: owner approves');
reset role;
select pg_temp.ok((select window_minutes = 15 and unlock_expires_at = now() + interval '15 minutes'
  from public.unlock_requests where id = pg_temp.v('em')), 'D: window is 15 minutes');
set local role service_role;
select pg_temp.drain();
select pg_temp.ok(pg_temp.unlocks(pg_temp.v('mdev')) = 1, 'D: temporary policy');
select pg_temp.ack(pg_temp.v('mdev'), 's7-m');
set local role authenticated;
select pg_temp.login(pg_temp.u(3));
select pg_temp.fails($q$select public.create_unlock_request(pg_temp.v('private_rule'), pg_temp.v('mdev'), 'emergency')$q$,
  '42501', 'D: unassigned rule cannot be unlocked');
reset role;
alter table public.unlock_requests disable trigger user;
update public.unlock_requests set requested_at = requested_at - interval '16 minutes',
  available_at = available_at - interval '16 minutes', decision_deadline = decision_deadline - interval '16 minutes',
  approved_at = approved_at - interval '16 minutes', unlock_expires_at = unlock_expires_at - interval '16 minutes'
 where id = pg_temp.v('em');
alter table public.unlock_requests enable trigger user;
set local role service_role;
select public.advance_unlock_requests();
select pg_temp.drain();
select pg_temp.ok(pg_temp.unlocks(pg_temp.v('mdev')) = 0, 'D: expiry restores the restrictions');
select pg_temp.ok(pg_temp.ack(pg_temp.v('mdev'), 's7-m') = 'applied', 'D: restored policy acknowledged');
set local role authenticated;
select pg_temp.fails($q$select public.create_unlock_request(pg_temp.v('frule'), pg_temp.v('mdev'), 'emergency')$q$,
  '23514', 'D: one emergency unlock per day');
select pg_temp.ok((select sum(emergency_unlocks) = 1 from public.daily_usage_stats), 'D: counted once');
reset role;
select pg_temp.ok(exists (select 1 from private.audit_events where event_type = 'unlock.approved'), 'D: audited');

-- Scenario E: subscription and payment
set local role service_role;
select public.record_payment_order('premium_individual', pg_temp.u(1), null, pg_temp.u(1),
  's7_p', 100, 'INR', 's7-idem-premium');
reset role;
select pg_temp.ok((select count(*) = 0 from public.subscriptions
  where user_id = pg_temp.u(1) and status = 'active' and current_period_end > now()
    and plan_id = (select id from public.subscription_plans where code = 'premium_individual')),
  'E: an order alone activates nothing');
set local role service_role;
select pg_temp.ok(pg_temp.pay('s7-ev-p', 's7_p', 100) = 'applied', 'E: verified webhook activates');
select pg_temp.ok(pg_temp.pay('s7-ev-p', 's7_p', 100) = 'duplicate', 'E: duplicate webhook is idempotent');
set local role authenticated;
select pg_temp.login(pg_temp.u(1));
select public.register_device('ios', 'extra ' || n) from generate_series(1, 2) n;
reset role;
update public.subscriptions set current_period_end = now() - interval '1 second' where user_id = pg_temp.u(1);
set local role authenticated;
select pg_temp.ok((select count(*) = 3 from public.devices where user_id = pg_temp.u(1))
  and exists (select 1 from public.blocking_rules where id = pg_temp.v('arule')), 'E: expiry preserves resources');
select pg_temp.fails($q$select public.register_device('ios', 'over')$q$, 'FL001', 'E: over quota additions blocked');
select pg_temp.ok((select count(*) = 1 from public.payment_records where provider_order_id = 's7_p'),
  'E: one payment record');

-- Scenario F: an unrelated user
select pg_temp.login(pg_temp.u(5));
select pg_temp.ok((select count(*) from public.activity_logs where user_id <> pg_temp.u(5)) = 0
  and (select count(*) from public.daily_usage_stats) = 0, 'F: no activity access');
select pg_temp.ok((select count(*) from public.devices) = 0
  and (select count(*) from public.blocking_rules) = 0, 'F: no device or rule access');
select pg_temp.fails($q$select public.revoke_device(pg_temp.v('adev'))$q$, '42501', 'F: cannot revoke a device');
select pg_temp.fails($q$select public.update_blocking_rule(pg_temp.v('arule'), p_is_enabled => false)$q$,
  '42501', 'F: cannot modify a rule');
select pg_temp.fails($q$select * from public.get_family_usage_summary(pg_temp.v('fam'), current_date, current_date)$q$,
  '42501', 'F: no family activity');
select pg_temp.fails($q$select public.decide_unlock_request(pg_temp.v('req'), true)$q$,
  '42501', 'F: cannot approve');
select pg_temp.ok((select count(*) from public.subscriptions where user_id is distinct from pg_temp.u(5)) = 0
  and (select count(*) from public.payment_records) = 0, 'F: no subscription access');

rollback;

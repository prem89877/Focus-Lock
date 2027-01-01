-- Run after all migrations, on a DISPOSABLE database only: psql -v ON_ERROR_STOP=1 -f 005_phase5_tests.sql
-- Everything is rolled back. Paid periods are expired by editing timestamps as superuser.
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
$$ select ('00000000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.v(k text) returns uuid language sql stable as
$$ select current_setting('t.' || k)::uuid $$;
create function pg_temp.keep(k text, x uuid) returns void language sql as
$$ select set_config('t.' || k, x::text, true) $$;
create function pg_temp.hook(ev text, ord text, st text, amt bigint, days integer default 30)
returns text language sql as
$$ select public.process_payment_webhook(ev, 'payment.' || st, sha256(convert_to(ev, 'UTF8')), true,
     now(), ord, 'pay_' || ord, st, amt, 'INR',
     case when st = 'captured' then now() + make_interval(days => days) end) $$;
create function pg_temp.q(res text, fam uuid default null) returns record language sql as
$$ select s from public.get_quota_status(fam) s where s.resource = res $$;
create function pg_temp.used(res text, fam uuid default null) returns integer language sql as
$$ select used from public.get_quota_status(fam) where resource = res $$;
create function pg_temp.flag(res text, fam uuid default null) returns text language sql as
$$ select over_quota::text || '/' || can_add::text from public.get_quota_status(fam) where resource = res $$;
grant execute on function pg_temp.login(uuid), pg_temp.ok(boolean,text), pg_temp.fails(text,text,text),
  pg_temp.u(integer), pg_temp.v(text), pg_temp.keep(text,uuid),
  pg_temp.hook(text,text,text,bigint,integer), pg_temp.used(text,uuid), pg_temp.flag(text,uuid)
  to authenticated, service_role, anon;

-- 1 = family owner, 2-7 = members, 8 = outsider
insert into auth.users (id, email, email_confirmed_at)
select pg_temp.u(n), 'u' || n || '@test.invalid', now() from generate_series(1, 8) n;

select pg_temp.ok((select string_agg(code || ':' || coalesce(max_personal_devices, max_family_devices)
    || ':' || coalesce(max_personal_rules::text, '-'), ',' order by code) from public.subscription_plans)
  = 'family:15:-,free_individual:2:10,premium_individual:5:-', 'plan quotas are seeded');

-- Free personal quotas
set local role authenticated;
select pg_temp.login(pg_temp.u(1));
select public.register_device('android', 'd' || n) from generate_series(1, 2) n;
select pg_temp.fails($q$select public.register_device('android','d3')$q$, 'FL001', 'free: third device blocked');
select public.create_blocking_rule('r' || n) from generate_series(1, 10) n;
select pg_temp.fails($q$select public.create_blocking_rule('r11')$q$, 'FL001', 'free: eleventh rule blocked');
select pg_temp.ok(pg_temp.flag('personal_rules') = 'false/false', 'at limit is not over quota');

-- A family without a Family plan can be created but cannot grow
select pg_temp.keep('fam', public.create_family('Fam'));
select pg_temp.fails($q$select public.create_family_invitation(pg_temp.v('fam'), sha256('x'))$q$,
  'FL001', 'no Family plan: invitation blocked');
select pg_temp.fails($q$select public.create_blocking_rule('f', pg_temp.v('fam'))$q$,
  'FL001', 'no Family plan: family rule blocked');
select pg_temp.fails($q$select public.record_verified_payment('o','p','captured',1,'INR',now(),now())$q$,
  '42501', 'client cannot record payments');
select pg_temp.fails($q$insert into public.subscriptions (scope_type) values ('user')$q$,
  '42501', 'client cannot write subscriptions');
select pg_temp.fails($q$select * from private.webhook_events$q$, '42501', 'webhook events are private');

-- Payments
set local role service_role;
select pg_temp.keep('pay', public.record_payment_order('premium_individual', pg_temp.u(1), null,
  pg_temp.u(1), 'ord_p1', 100, 'INR', 'idem-premium-1'));
select pg_temp.ok(public.record_payment_order('premium_individual', pg_temp.u(1), null,
  pg_temp.u(1), 'ord_p1', 100, 'INR', 'idem-premium-1') = pg_temp.v('pay'), 'order retry is idempotent');
select pg_temp.fails($q$select public.record_payment_order('premium_individual', pg_temp.u(1), null,
  pg_temp.u(1), 'ord_p1', 999, 'INR', 'idem-premium-1')$q$, '23505', 'idempotency key reuse rejected');
select pg_temp.fails($q$select public.record_payment_order('family', null, pg_temp.v('fam'),
  pg_temp.u(2), 'ord_x', 100, 'INR', 'idem-bad-payer')$q$, '42501', 'only the owner buys for a family');
select pg_temp.fails($q$select public.record_payment_order('family', pg_temp.u(1), null,
  pg_temp.u(1), 'ord_x', 100, 'INR', 'idem-bad-scope')$q$, '22023', 'plan scope must match owner');
select pg_temp.ok(public.process_payment_webhook('ev1', 'payment.captured', sha256('a'), false, now(),
  'ord_p1', 'pay_ord_p1', 'captured', 100, 'INR', now() + interval '30 days') = 'rejected',
  'unverified webhook rejected');
select pg_temp.ok(pg_temp.hook('ev-bad', 'ord_p1', 'captured', 1) = 'amount_mismatch', 'wrong amount rejected');
select pg_temp.ok(pg_temp.hook('ev-unknown', 'nope', 'captured', 100) = 'unknown_order', 'unknown order');
select pg_temp.ok(pg_temp.hook('ev1', 'ord_p1', 'captured', 100) = 'applied',
  'forged event ID does not block the verified one');
select pg_temp.ok(pg_temp.hook('ev1', 'ord_p1', 'captured', 100) = 'duplicate', 'webhook replay ignored');
select pg_temp.ok(pg_temp.hook('ev0', 'ord_p1', 'failed', 100) = 'ignored', 'late failure ignored');

set local role authenticated;
select public.register_device('android', 'p' || n) from generate_series(3, 5) n;
select pg_temp.fails($q$select public.register_device('android','p6')$q$, 'FL001', 'premium: sixth device blocked');
select public.create_blocking_rule('r11');
select pg_temp.ok(pg_temp.used('personal_rules') = 11, 'premium: unlimited rules');
select pg_temp.ok((select count(*) from public.payment_records) = 1, 'payer reads own payment');
select pg_temp.login(pg_temp.u(8));
select pg_temp.ok((select count(*) from public.payment_records) = 0
  and (select count(*) from public.subscriptions) = 0, 'others see no billing rows');

-- Expiry keeps data and blocks additions
reset role;
update public.subscriptions set current_period_end = now() - interval '1 second' where user_id = pg_temp.u(1);
set local role authenticated;
select pg_temp.login(pg_temp.u(1));
select pg_temp.ok(pg_temp.used('personal_devices') = 5 and pg_temp.used('personal_rules') = 11,
  'expiry keeps devices and rules');
select pg_temp.ok(pg_temp.flag('personal_devices') = 'true/false', 'expired scope is over quota');
select pg_temp.fails($q$select public.register_device('android','p7')$q$, 'FL001', 'over quota: no new device');
select public.revoke_device(id) from public.devices
 where user_id = pg_temp.u(1) order by name limit 4;
select public.register_device('android', 'after remediation');
select pg_temp.ok(pg_temp.used('personal_devices') = 2, 'user remediation restores additions');

-- Family plan: six members including the owner
set local role service_role;
select public.record_payment_order('family', null, pg_temp.v('fam'), pg_temp.u(1),
  'ord_f1', 500, 'INR', 'idem-family-1');
select pg_temp.ok(pg_temp.hook('ev-f1', 'ord_f1', 'captured', 500) = 'applied', 'family plan activated');
set local role authenticated;
select public.create_family_invitation(pg_temp.v('fam'), sha256(convert_to('tok' || n, 'UTF8')))
  from generate_series(2, 7) n;
do $$
begin
  for n in 2..6 loop
    perform pg_temp.login(pg_temp.u(n));
    perform public.accept_family_invitation('tok' || n);
  end loop;
end $$;
select pg_temp.login(pg_temp.u(7));
select pg_temp.fails($q$select public.accept_family_invitation('tok7')$q$, 'FL001', 'seventh member blocked');
select pg_temp.login(pg_temp.u(1));
select pg_temp.fails($q$select public.create_family_invitation(pg_temp.v('fam'), sha256('z'))$q$,
  'FL001', 'full family cannot invite');
select public.create_blocking_rule('fr' || n, pg_temp.v('fam')) from generate_series(1, 12) n;
select pg_temp.ok(pg_temp.used('family_rules', pg_temp.v('fam')) = 12, 'family rules are unlimited');

-- Family devices: fifteen, counted separately from personal
reset role;
insert into public.devices (user_id, platform_id, family_id, name)
select pg_temp.u(2), p.id, pg_temp.v('fam'), 'fd' || n
  from public.platforms p, generate_series(1, 15) n where p.code = 'android';
select pg_temp.fails($q$insert into public.devices (user_id, platform_id, family_id, name)
  select pg_temp.u(3), id, pg_temp.v('fam'), 'x' from public.platforms where code = 'android'$q$,
  'FL001', 'sixteenth family device blocked, direct writes included');
set local role authenticated;
select pg_temp.login(pg_temp.u(1));
select pg_temp.fails($q$select public.request_device_family_assignment(
  (select id from public.devices where name = 'after remediation'), pg_temp.v('fam'))$q$,
  'FL001', 'assignment to a full family blocked');
select pg_temp.login(pg_temp.u(2));
select public.register_device('ios', 'personal ' || n) from generate_series(1, 2) n;
select pg_temp.ok(pg_temp.used('personal_devices') = 2, 'family devices do not use personal quota');
select pg_temp.fails($q$select public.register_device('ios','personal 3')$q$, 'FL001',
  'Family plan does not upgrade a member''s personal plan');

-- Failed renewal, cancellation, refund
set local role service_role;
select public.record_payment_order('family', null, pg_temp.v('fam'), pg_temp.u(1),
  'ord_f2', 500, 'INR', 'idem-family-2');
reset role;
update public.payment_records set provider_event_at = now() - interval '1 day' where provider_order_id = 'ord_f1';
set local role service_role;
select pg_temp.hook('ev-f2', 'ord_f2', 'failed', 500);
select pg_temp.ok((select status from public.subscriptions where family_id = pg_temp.v('fam')) = 'past_due',
  'failed renewal is past_due');
set local role authenticated;
select pg_temp.login(pg_temp.u(1));
select pg_temp.ok((select plan_code from public.get_quota_status(pg_temp.v('fam')) limit 1) = 'family',
  'past_due keeps the paid period');
select public.cancel_subscription(id) from public.subscriptions where family_id = pg_temp.v('fam');
select pg_temp.ok((select status = 'cancelled' and current_period_end > now() from public.subscriptions
  where family_id = pg_temp.v('fam')), 'cancel keeps access until period end');
set local role service_role;
select pg_temp.ok(pg_temp.hook('ev-f3', 'ord_f1', 'refunded', 500) = 'applied', 'refund applied');
select pg_temp.ok(pg_temp.hook('ev-f4', 'ord_f1', 'captured', 500) = 'ignored', 'capture after refund ignored');
set local role authenticated;
select pg_temp.ok((select status from public.subscriptions where family_id = pg_temp.v('fam')) = 'expired'
  and pg_temp.used('family_members', pg_temp.v('fam')) = 6
  and pg_temp.used('family_devices', pg_temp.v('fam')) = 15, 'refund ends plan and keeps members and devices');

-- Retention
reset role;
insert into public.activity_logs (user_id, event_type, event_code, occurred_at) values
  (pg_temp.u(2), 'security', 'test.old', now() - interval '91 days'),
  (pg_temp.u(2), 'security', 'test.new', now() - interval '89 days');
insert into public.daily_usage_stats (user_id, device_id, stat_date) values
  (pg_temp.u(2), gen_random_uuid(), (now() at time zone 'UTC')::date - 91),
  (pg_temp.u(2), gen_random_uuid(), (now() at time zone 'UTC')::date - 90);
insert into private.audit_events (actor_type, event_type, entity_type, occurred_at)
values ('system', 'test.ancient', 'test', now() - interval '2 years');
set local role service_role;
select public.purge_expired_activity();
reset role;
select pg_temp.ok(not exists (select 1 from public.activity_logs where event_code = 'test.old')
  and exists (select 1 from public.activity_logs where event_code = 'test.new'), '90-day activity purge');
select pg_temp.ok((select count(*) from public.daily_usage_stats where user_id = pg_temp.u(2)) = 1,
  '90-day statistics purge');
select pg_temp.ok(exists (select 1 from private.audit_events where event_type = 'test.ancient')
  and (select count(*) from public.payment_records) = 3, 'audit and payments are not purged');

-- Account deletion
select pg_temp.fails($q$delete from auth.users where id = pg_temp.u(1)$q$, '23514',
  'owner of an active family cannot be deleted');
set local role authenticated;
select pg_temp.login(pg_temp.u(1));
select pg_temp.ok((select count(*) from public.account_deletion_blockers(pg_temp.u(1))) = 1, 'blocker listed');
select pg_temp.ok((select count(*) from public.account_deletion_blockers(pg_temp.u(2))) = 0,
  'blockers of another user are hidden');
select public.transfer_family_ownership(pg_temp.v('fam'), pg_temp.u(2));
select public.invite_accountability_partner(sha256('invite-to-1'), 'u1@test.invalid')
  from (select pg_temp.login(pg_temp.u(8))) s;
reset role;
delete from auth.users where id = pg_temp.u(1);
set constraints all immediate;
select pg_temp.ok(not exists (select 1 from public.profiles where id = pg_temp.u(1))
  and not exists (select 1 from public.devices where user_id = pg_temp.u(1))
  and not exists (select 1 from public.blocking_rules where user_id = pg_temp.u(1))
  and not exists (select 1 from public.activity_logs where user_id = pg_temp.u(1))
  and not exists (select 1 from public.accountability_partners where invited_email = 'u1@test.invalid'),
  'account deletion removes personal data and e-mail references');
select pg_temp.ok((select count(*) from public.payment_records) = 3
  and not exists (select 1 from public.payment_records where payer_user_id = pg_temp.u(1))
  and exists (select 1 from public.subscriptions where anonymized_at is not null and user_id is null)
  and exists (select 1 from private.audit_events where event_type = 'account.deleted'),
  'payment and audit history is retained without the profile link');
select pg_temp.fails($q$delete from public.payment_records$q$, '42501', 'payments cannot be deleted');

-- Security regression
select pg_temp.ok(not exists (select 1 from pg_catalog.pg_class c
  where c.relnamespace in ('public'::regnamespace, 'private'::regnamespace)
    and c.relkind = 'r' and not c.relrowsecurity), 'RLS on every table');
select pg_temp.ok(not exists (select 1 from pg_catalog.pg_proc p
  where p.pronamespace in ('public'::regnamespace, 'private'::regnamespace)
    and has_function_privilege('anon', p.oid, 'execute')), 'anon cannot execute any function');
select pg_temp.ok(not has_function_privilege('authenticated', p, 'execute'), 'server-only: ' || p)
  from unnest(array['public.record_payment_order(text,uuid,uuid,uuid,text,bigint,text,text)',
    'public.process_payment_webhook(text,text,bytea,boolean,timestamptz,text,text,text,bigint,text,timestamptz)',
    'public.purge_expired_activity(integer)', 'public.expire_subscriptions()']) p;

rollback;

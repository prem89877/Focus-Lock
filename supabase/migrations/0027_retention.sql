-- Purpose: 90-day deletion for activity_logs and daily_usage_stats ONLY.
-- private.audit_events and payment_records are never touched here.
begin;

create function public.purge_expired_activity(p_batch integer default 10000) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_logs integer; v_stats integer;
begin
  if p_batch is null or p_batch not between 1 and 100000 then
    raise exception 'invalid batch size' using errcode = '22023';
  end if;
  delete from public.activity_logs where id in (
    select id from public.activity_logs
     where occurred_at < now() - interval '90 days'
     order by occurred_at limit p_batch for update skip locked);
  get diagnostics v_logs = row_count;
  -- Keeps today and the 90 preceding UTC days.
  delete from public.daily_usage_stats where id in (
    select id from public.daily_usage_stats
     where stat_date < (now() at time zone 'UTC')::date - 90
     order by stat_date limit p_batch for update skip locked);
  get diagnostics v_stats = row_count;
  return jsonb_build_object('activity_logs', v_logs, 'daily_usage_stats', v_stats);
end $$;

revoke all on function public.purge_expired_activity(integer) from public, anon, authenticated;
grant execute on function public.purge_expired_activity(integer) to service_role;

-- Schedules only when pg_cron is already enabled. Otherwise see docs/BILLING_AND_RETENTION.md.
do $$
begin
  if exists (select 1 from pg_catalog.pg_extension where extname = 'pg_cron') then
    perform cron.schedule('focuslock-purge-activity', '17 * * * *',
      'select public.purge_expired_activity(50000)');
    perform cron.schedule('focuslock-expire-subscriptions', '23 * * * *',
      'select public.expire_subscriptions()');
  else
    raise notice 'pg_cron is not enabled: schedule purge_expired_activity() externally';
  end if;
end $$;

commit;

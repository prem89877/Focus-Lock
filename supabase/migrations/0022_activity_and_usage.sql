-- Purpose: minimised activity log, daily aggregates, device ingestion and family aggregates.
-- No URLs, free text or free-form metadata. The 90-day cleanup job is installed in Phase 5.
begin;

create table public.activity_logs (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null constraint activity_logs_user_fk
                    references public.profiles(id) on delete cascade,
  family_id       uuid,   -- scope snapshot; no FK on family, device or rule
  device_id       uuid,
  rule_id         uuid,
  event_type      text not null,
  event_code      text not null,
  domain          text,   -- only a domain that the matched rule itself lists
  client_event_id uuid,
  occurred_at     timestamptz not null default now(),  -- server receipt time
  constraint activity_logs_type_chk check (event_type in
    ('block_attempt','enforcement','rule_change','unlock','device_registration','device_sync','security')),
  constraint activity_logs_code_chk check (event_code ~ '^[a-z0-9_.]{1,64}$'),
  constraint activity_logs_domain_chk check (domain is null
    or (event_type in ('block_attempt','enforcement') and private.is_valid_domain(domain))),
  constraint activity_logs_client_event_uq unique (device_id, client_event_id)
);
create index activity_logs_user_idx on public.activity_logs (user_id, occurred_at desc);
create index activity_logs_family_idx on public.activity_logs (family_id, occurred_at desc)
  where family_id is not null;
create index activity_logs_rule_idx on public.activity_logs (rule_id) where rule_id is not null;
create index activity_logs_occurred_idx on public.activity_logs (occurred_at);  -- retention

create table public.daily_usage_stats (
  id                 uuid primary key default gen_random_uuid(),
  user_id            uuid not null constraint daily_usage_stats_user_fk
                       references public.profiles(id) on delete cascade,
  device_id          uuid not null,
  family_id          uuid,          -- keeps personal and family numbers apart
  stat_date          date not null, -- UTC
  blocked_attempts   integer not null default 0,
  enforcement_events integer not null default 0,
  unlocks            integer not null default 0,
  emergency_unlocks  integer not null default 0,
  updated_at         timestamptz not null default now(),
  constraint daily_usage_stats_uq unique nulls not distinct (user_id, device_id, family_id, stat_date),
  constraint daily_usage_stats_counts_chk check (blocked_attempts >= 0 and enforcement_events >= 0
    and unlocks >= 0 and emergency_unlocks >= 0 and emergency_unlocks <= unlocks)
);
create index daily_usage_stats_family_idx on public.daily_usage_stats (family_id, stat_date)
  where family_id is not null;
create index daily_usage_stats_date_idx on public.daily_usage_stats (stat_date);  -- retention

-- Totals are derived here only, so a device cannot submit its own totals.
create function private.roll_up_activity() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_block int; v_enforce int; v_unlock int; v_emergency int;
begin
  v_block := (new.event_type = 'block_attempt')::int;
  v_enforce := (new.event_type = 'enforcement')::int;
  v_unlock := (new.event_type = 'unlock'
               and new.event_code in ('unlock.approved','unlock.emergency_approved'))::int;
  v_emergency := (new.event_code = 'unlock.emergency_approved')::int;
  if new.device_id is null or v_block + v_enforce + v_unlock = 0 then return null; end if;
  insert into public.daily_usage_stats as s
    (user_id, device_id, family_id, stat_date, blocked_attempts, enforcement_events,
     unlocks, emergency_unlocks)
  values (new.user_id, new.device_id, new.family_id, (new.occurred_at at time zone 'UTC')::date,
          v_block, v_enforce, v_unlock, v_emergency)
  on conflict (user_id, device_id, family_id, stat_date) do update
     set blocked_attempts = s.blocked_attempts + excluded.blocked_attempts,
         enforcement_events = s.enforcement_events + excluded.enforcement_events,
         unlocks = s.unlocks + excluded.unlocks,
         emergency_unlocks = s.emergency_unlocks + excluded.emergency_unlocks,
         updated_at = now();
  return null;
end $$;
create trigger activity_logs_roll_up after insert on public.activity_logs
  for each row execute function private.roll_up_activity();

-- Trusted server only, authenticated by the device secret hash. Returns the number stored.
-- Replays (same client_event_id) and events for rules not assigned to the device are skipped.
create function public.ingest_device_activity(p_secret_hash bytea, p_events jsonb) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  d public.devices := private.require_device(p_secret_hash);
  e jsonb; v_rule uuid; v_event uuid; v_domain text; v_count integer := 0; v_rows integer;
begin
  if p_events is null or jsonb_typeof(p_events) <> 'array'
     or jsonb_array_length(p_events) not between 1 and 100 then
    raise exception 'send 1 to 100 events' using errcode = '22023';
  end if;
  for e in select value from jsonb_array_elements(p_events) loop
    if jsonb_typeof(e) <> 'object'
       or exists (select 1 from jsonb_object_keys(e) k
                   where k not in ('client_event_id','event_type','event_code','rule_id','domain'))
       or coalesce(e ->> 'event_type', '') not in ('block_attempt','enforcement')
       or coalesce(e ->> 'event_code', '') !~ '^[a-z0-9_]{1,40}$'
       or e ->> 'client_event_id' is null or e ->> 'rule_id' is null
       or (e ->> 'domain' is not null and not private.is_valid_domain(e ->> 'domain')) then
      raise exception 'invalid event' using errcode = '22023';
    end if;
    v_event := (e ->> 'client_event_id')::uuid;
    v_rule := (e ->> 'rule_id')::uuid;
    v_domain := e ->> 'domain';
    if not exists (select 1 from public.rule_device_assignments
                    where rule_id = v_rule and device_id = d.id) then
      continue;
    end if;
    -- A domain the rule does not list is dropped, never stored.
    if v_domain is not null and not exists (
         select 1 from public.rule_targets t where t.rule_id = v_rule and t.domain = v_domain
         union all
         select 1 from public.rule_targets t
           join public.category_entries c on c.category_id = t.category_id and c.entry_type = 'domain'
          where t.rule_id = v_rule and c.domain = v_domain) then
      v_domain := null;
    end if;
    insert into public.activity_logs
      (user_id, family_id, device_id, rule_id, event_type, event_code, domain, client_event_id)
    values (d.user_id, d.family_id, d.id, v_rule, e ->> 'event_type', e ->> 'event_code',
            v_domain, v_event)
    on conflict (device_id, client_event_id) do nothing;
    get diagnostics v_rows = row_count;
    v_count := v_count + v_rows;
  end loop;
  return v_count;
end $$;

-- Family owner/admin: one total per active member, family-scoped numbers only.
create function public.get_family_usage_summary(p_family_id uuid, p_from date, p_to date)
returns table (user_id uuid, display_name text, blocked_attempts bigint,
               enforcement_events bigint, unlocks bigint, emergency_unlocks bigint)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.has_family_role(p_family_id, array['owner','admin']) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 90 then
    raise exception 'invalid date range' using errcode = '22023';
  end if;
  return query
    select m.user_id, p.display_name,
           coalesce(sum(s.blocked_attempts), 0)::bigint,
           coalesce(sum(s.enforcement_events), 0)::bigint,
           coalesce(sum(s.unlocks), 0)::bigint,
           coalesce(sum(s.emergency_unlocks), 0)::bigint
      from public.family_memberships m
      join public.profiles p on p.id = m.user_id
      left join public.daily_usage_stats s
        on s.family_id = m.family_id and s.user_id = m.user_id
       and s.stat_date between p_from and p_to
     where m.family_id = p_family_id and m.status = 'active'
     group by m.user_id, p.display_name
     order by m.user_id;
end $$;

alter table public.activity_logs enable row level security;
alter table public.daily_usage_stats enable row level security;
revoke all on public.activity_logs, public.daily_usage_stats
  from public, anon, authenticated, service_role;
grant select on public.activity_logs, public.daily_usage_stats to authenticated, service_role;

-- Detailed rows are visible only to the user they belong to, never to family admins.
create policy activity_logs_select_own on public.activity_logs for select to authenticated
  using (user_id = (select auth.uid()));
create policy daily_usage_stats_select_own on public.daily_usage_stats for select to authenticated
  using (user_id = (select auth.uid()));

revoke all on function private.roll_up_activity() from public, anon, authenticated;
revoke all on function public.ingest_device_activity(bytea,jsonb) from public, anon, authenticated;
grant execute on function public.ingest_device_activity(bytea,jsonb) to service_role;
revoke all on function public.get_family_usage_summary(uuid,date,date) from public, anon, authenticated;
grant execute on function public.get_family_usage_summary(uuid,date,date) to authenticated;

commit;

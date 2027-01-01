-- Purpose: Razorpay payment records, private webhook events, idempotent out-of-order processing.
-- Signatures are verified by the trusted server. SQL only records what the server reports.
begin;

create table public.payment_records (
  id                  uuid primary key default gen_random_uuid(),
  subscription_id     uuid not null constraint payment_records_subscription_fk
                        references public.subscriptions(id),
  payer_user_id       uuid constraint payment_records_payer_fk
                        references public.profiles(id) on delete set null,
  provider            text not null default 'razorpay',
  provider_order_id   text not null,
  provider_payment_id text,
  amount_minor        bigint not null,  -- paise for INR
  currency            text not null,
  status              text not null default 'created',
  idempotency_key     text not null,
  verification_method text,
  verified_at         timestamptz,
  provider_event_at   timestamptz,
  period_start        timestamptz,
  period_end          timestamptz,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  constraint payment_records_order_uq unique (provider, provider_order_id),
  constraint payment_records_payment_uq unique (provider, provider_payment_id),
  constraint payment_records_idempotency_uq unique (idempotency_key),
  constraint payment_records_provider_chk check (provider ~ '^[a-z][a-z0-9_]{1,29}$'),
  constraint payment_records_ids_chk check (
    char_length(provider_order_id) between 1 and 100
    and (provider_payment_id is null or char_length(provider_payment_id) between 1 and 100)
    and char_length(idempotency_key) between 8 and 200),
  constraint payment_records_amount_chk check (amount_minor > 0),
  constraint payment_records_currency_chk check (currency ~ '^[A-Z]{3}$'),
  constraint payment_records_status_chk check (status in ('created','failed','captured','refunded')),
  constraint payment_records_method_chk check (verification_method is null
    or verification_method in ('checkout_signature','webhook_signature')),
  constraint payment_records_captured_chk check (status <> 'captured'
    or (provider_payment_id is not null and verified_at is not null and period_end is not null))
);
create index payment_records_subscription_idx on public.payment_records (subscription_id, status);
create index payment_records_payer_idx on public.payment_records (payer_user_id);

-- No payload body is kept: only identifiers, a hash and the processing outcome.
create table private.webhook_events (
  id                  uuid primary key default gen_random_uuid(),
  provider            text not null default 'razorpay',
  provider_event_id   text not null,
  event_type          text not null,
  provider_order_id   text,
  provider_payment_id text,
  payload_sha256      bytea not null,
  signature_verified  boolean not null,
  status              text not null,
  attempts            integer not null default 1,
  error_code          text,
  event_created_at    timestamptz,
  received_at         timestamptz not null default now(),
  processed_at        timestamptz,
  constraint webhook_events_ids_chk check (char_length(provider_event_id) between 1 and 200
    and char_length(event_type) between 1 and 100),
  constraint webhook_events_hash_chk check (octet_length(payload_sha256) = 32),
  constraint webhook_events_status_chk
    check (status in ('processed','ignored','failed','rejected')),
  constraint webhook_events_error_chk
    check (error_code is null or error_code ~ '^[A-Za-z0-9_.:-]{1,64}$')
);
-- Only verified events reserve an event ID, so a forged request cannot block the real one.
create unique index webhook_events_verified_uq
  on private.webhook_events (provider, provider_event_id) where signature_verified;
create index webhook_events_status_idx on private.webhook_events (status, received_at);
alter table private.webhook_events enable row level security;
revoke all on private.webhook_events from public, anon, authenticated, service_role;
grant select on private.webhook_events to service_role;

create function private.block_payment_delete() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception 'payment records are retained, not deleted' using errcode = '42501';
end $$;
create trigger payment_records_no_delete before delete on public.payment_records
  for each row execute function private.block_payment_delete();
create trigger payment_records_no_truncate before truncate on public.payment_records
  for each statement execute function private.block_payment_delete();
create trigger payment_records_set_updated_at before update on public.payment_records
  for each row execute function private.set_updated_at();

-- Rebuilds subscription state from its payments, so event arrival order does not matter.
create function private.refresh_subscription(p_subscription_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_start timestamptz; v_end timestamptz; v_captured_at timestamptz;
begin
  select min(period_start), max(period_end), max(provider_event_at)
    into v_start, v_end, v_captured_at
    from public.payment_records
   where subscription_id = p_subscription_id and status = 'captured';
  update public.subscriptions s
     set current_period_start = v_start,
         current_period_end = v_end,
         status = case
           when s.anonymized_at is not null then 'expired'
           when v_end is null and exists (select 1 from public.payment_records r
                  where r.subscription_id = s.id and r.status = 'refunded') then 'expired'
           when v_end is null then 'pending'
           when v_end <= now() then 'expired'
           when s.cancel_requested_at is not null then 'cancelled'
           when s.last_failure_at > v_captured_at then 'past_due'
           else 'active' end
   where s.id = p_subscription_id;
end $$;

-- created(0) < failed(1) < captured(2) < refunded(3). A lower or equal rank is ignored.
create function private.apply_payment_outcome(
  p_order_id text, p_payment_id text, p_status text, p_amount_minor bigint, p_currency text,
  p_event_at timestamptz, p_period_end timestamptz, p_method text
) returns text
language plpgsql security definer set search_path = '' as $$
declare
  r public.payment_records%rowtype;
  v_ranks constant text[] := array['created','failed','captured','refunded'];
begin
  if p_status is null or p_status not in ('failed','captured','refunded')
     or p_event_at is null or p_event_at > now() + interval '10 minutes'
     or p_payment_id is null then
    raise exception 'invalid payment outcome' using errcode = '22023';
  end if;
  select * into r from public.payment_records
   where provider = 'razorpay' and provider_order_id = p_order_id for update;
  if r.id is null then return 'unknown_order'; end if;
  if r.amount_minor is distinct from p_amount_minor or r.currency is distinct from p_currency then
    return 'amount_mismatch';
  end if;
  if array_position(v_ranks, p_status) <= array_position(v_ranks, r.status) then
    return 'ignored';
  end if;
  if p_status = 'captured' and (p_period_end is null or p_period_end <= p_event_at
       or p_period_end > p_event_at + interval '400 days') then
    raise exception 'invalid paid period' using errcode = '22023';
  end if;
  perform 1 from public.subscriptions where id = r.subscription_id for update;
  update public.payment_records
     set status = p_status, provider_payment_id = p_payment_id,
         verification_method = p_method, verified_at = now(), provider_event_at = p_event_at,
         period_start = case when p_status = 'captured' then p_event_at else period_start end,
         period_end = case when p_status = 'captured' then p_period_end else period_end end
   where id = r.id;
  if p_status = 'failed' then
    update public.subscriptions set last_failure_at = greatest(last_failure_at, p_event_at)
     where id = r.subscription_id;
  elsif p_status = 'captured' then
    -- A new payment after a cancellation resumes the subscription.
    update public.subscriptions set cancel_requested_at = null
     where id = r.subscription_id and cancel_requested_at < p_event_at;
  end if;
  perform private.refresh_subscription(r.subscription_id);
  perform private.record_audit_event('billing.payment_' || p_status, 'payment_record', r.id,
    (select family_id from public.subscriptions where id = r.subscription_id),
    '{}'::jsonb, 'service');
  return 'applied';
end $$;

create function public.record_payment_order(
  p_plan_code text, p_user_id uuid, p_family_id uuid, p_payer_user_id uuid,
  p_order_id text, p_amount_minor bigint, p_currency text, p_idempotency_key text
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_plan public.subscription_plans%rowtype;
  r public.payment_records%rowtype;
  v_sub uuid;
begin
  select * into v_plan from public.subscription_plans where code = p_plan_code and is_active;
  if v_plan.id is null or v_plan.is_default
     or num_nonnulls(p_user_id, p_family_id) <> 1
     or (v_plan.scope_type = 'user') <> (p_user_id is not null) then
    raise exception 'invalid plan or owner' using errcode = '22023';
  end if;
  if (p_user_id is not null and p_payer_user_id is distinct from p_user_id)
     or (p_family_id is not null and not exists (
           select 1 from public.family_memberships m
             join public.families f on f.id = m.family_id and f.status = 'active'
            where m.family_id = p_family_id and m.user_id = p_payer_user_id
              and m.status = 'active' and m.role = 'owner')) then
    raise exception 'payer may not buy for this owner' using errcode = '42501';
  end if;
  -- Serialises retries that carry the same key.
  perform pg_advisory_xact_lock(hashtextextended('payment:' || coalesce(p_idempotency_key, ''), 0));
  select * into r from public.payment_records where idempotency_key = p_idempotency_key;
  if r.id is not null then
    if r.provider_order_id is distinct from p_order_id or r.amount_minor is distinct from p_amount_minor
       or r.currency is distinct from p_currency
       or not exists (select 1 from public.subscriptions s
                       where s.id = r.subscription_id and s.plan_id = v_plan.id
                         and s.user_id is not distinct from p_user_id
                         and s.family_id is not distinct from p_family_id) then
      raise exception 'idempotency key reused with different data' using errcode = '23505';
    end if;
    return r.id;
  end if;
  insert into public.subscriptions (scope_type, user_id, family_id, plan_id)
  values (v_plan.scope_type, p_user_id, p_family_id, v_plan.id)
  on conflict do nothing;
  select id into v_sub from public.subscriptions
   where plan_id = v_plan.id and user_id is not distinct from p_user_id
     and family_id is not distinct from p_family_id;
  insert into public.payment_records
    (subscription_id, payer_user_id, provider_order_id, amount_minor, currency, idempotency_key)
  values (v_sub, p_payer_user_id, p_order_id, p_amount_minor, p_currency, p_idempotency_key)
  returning * into r;
  perform private.record_audit_event('billing.order_created', 'payment_record', r.id,
    p_family_id, jsonb_build_object('plan', p_plan_code), 'service');
  return r.id;
end $$;

-- Checkout path: call only after the server has verified the Razorpay signature.
create function public.record_verified_payment(
  p_order_id text, p_payment_id text, p_status text, p_amount_minor bigint, p_currency text,
  p_event_at timestamptz, p_period_end timestamptz default null
) returns text
language plpgsql security definer set search_path = '' as $$
declare v_result text;
begin
  v_result := private.apply_payment_outcome(p_order_id, p_payment_id, p_status, p_amount_minor,
    p_currency, p_event_at, p_period_end, 'checkout_signature');
  if v_result in ('unknown_order','amount_mismatch') then
    raise exception 'payment rejected: %', v_result using errcode = '22023';
  end if;
  return v_result;
end $$;

-- Webhook path: event insert and payment change commit or roll back together.
-- p_status is null for event types that change nothing.
create function public.process_payment_webhook(
  p_event_id text, p_event_type text, p_payload_sha256 bytea, p_signature_verified boolean,
  p_event_at timestamptz, p_order_id text default null, p_payment_id text default null,
  p_status text default null, p_amount_minor bigint default null, p_currency text default null,
  p_period_end timestamptz default null
) returns text
language plpgsql security definer set search_path = '' as $$
declare v_old private.webhook_events%rowtype; v_result text := 'ignored'; v_state text;
begin
  if p_signature_verified is not true then
    insert into private.webhook_events (provider_event_id, event_type, payload_sha256,
      signature_verified, status, error_code, event_created_at, processed_at)
    values (p_event_id, p_event_type, p_payload_sha256, false, 'rejected', 'bad_signature',
      p_event_at, now());
    return 'rejected';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('webhook:' || p_event_id, 0));
  select * into v_old from private.webhook_events
   where provider = 'razorpay' and provider_event_id = p_event_id and signature_verified;
  if v_old.status in ('processed','ignored') then return 'duplicate'; end if;
  if p_status is not null then
    v_result := private.apply_payment_outcome(p_order_id, p_payment_id, p_status, p_amount_minor,
      p_currency, p_event_at, p_period_end, 'webhook_signature');
  end if;
  v_state := case v_result when 'applied' then 'processed' when 'ignored' then 'ignored'
                           else 'failed' end;
  if v_old.id is null then
    insert into private.webhook_events (provider_event_id, event_type, provider_order_id,
      provider_payment_id, payload_sha256, signature_verified, status, error_code,
      event_created_at, processed_at)
    values (p_event_id, p_event_type, p_order_id, p_payment_id, p_payload_sha256, true, v_state,
      case when v_state = 'failed' then v_result end, p_event_at, now());
  else
    update private.webhook_events
       set status = v_state, attempts = attempts + 1, processed_at = now(),
           error_code = case when v_state = 'failed' then v_result end
     where id = v_old.id;
  end if;
  return v_result;
end $$;

-- Cancel keeps access until the paid period ends.
create function public.cancel_subscription(p_subscription_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_user(); s public.subscriptions%rowtype;
begin
  select * into s from public.subscriptions where id = p_subscription_id for update;
  if s.id is null
     or not coalesce(s.user_id = v_uid
          or (s.family_id is not null and private.has_family_role(s.family_id, array['owner'])), false) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  update public.subscriptions set cancel_requested_at = coalesce(cancel_requested_at, now())
   where id = s.id;
  perform private.refresh_subscription(s.id);
  perform private.record_audit_event('billing.cancel_requested', 'subscription', s.id, s.family_id);
end $$;

-- Label maintenance only: entitlement already ends at current_period_end.
create function public.expire_subscriptions() returns integer
language plpgsql security definer set search_path = '' as $$
declare v_count integer;
begin
  update public.subscriptions set status = 'expired'
   where status in ('active','past_due','cancelled') and current_period_end <= now();
  get diagnostics v_count = row_count;
  return v_count;
end $$;

create function private.cancel_archived_family_subscription() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.subscriptions set cancel_requested_at = coalesce(cancel_requested_at, now()),
         status = case when status in ('active','past_due') then 'cancelled' else status end
   where family_id = new.id;
  return null;
end $$;
create trigger families_cancel_subscription after update of status on public.families
  for each row when (old.status = 'active' and new.status = 'archived')
  execute function private.cancel_archived_family_subscription();

alter table public.payment_records enable row level security;
revoke all on public.payment_records from public, anon, authenticated, service_role;
grant select on public.payment_records to service_role;
-- idempotency_key and verification details are deliberately not granted.
grant select (id, subscription_id, payer_user_id, provider, provider_order_id,
  provider_payment_id, amount_minor, currency, status, period_start, period_end,
  created_at, updated_at) on public.payment_records to authenticated;
create policy payment_records_select on public.payment_records for select to authenticated
  using (payer_user_id = (select auth.uid()));

do $$
declare f text;
begin
  foreach f in array array[
    'private.block_payment_delete()',
    'private.refresh_subscription(uuid)',
    'private.apply_payment_outcome(text,text,text,bigint,text,timestamptz,timestamptz,text)',
    'private.cancel_archived_family_subscription()',
    'public.record_payment_order(text,uuid,uuid,uuid,text,bigint,text,text)',
    'public.record_verified_payment(text,text,text,bigint,text,timestamptz,timestamptz)',
    'public.process_payment_webhook(text,text,bytea,boolean,timestamptz,text,text,text,bigint,text,timestamptz)',
    'public.cancel_subscription(uuid)',
    'public.expire_subscriptions()'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
  end loop;
  foreach f in array array[
    'public.record_payment_order(text,uuid,uuid,uuid,text,bigint,text,text)',
    'public.record_verified_payment(text,text,text,bigint,text,timestamptz,timestamptz)',
    'public.process_payment_webhook(text,text,bytea,boolean,timestamptz,text,text,text,bigint,text,timestamptz)',
    'public.expire_subscriptions()'] loop
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
grant execute on function public.cancel_subscription(uuid) to authenticated;

commit;

-- Purpose: data-driven plans, subscriptions (user XOR family), effective entitlement, RLS.
begin;

create table public.subscription_plans (
  id                   uuid primary key default gen_random_uuid(),
  code                 text not null,
  name                 text not null,
  scope_type           text not null,
  is_default           boolean not null default false,  -- applies when no paid period is running
  is_active            boolean not null default true,
  max_personal_devices integer,   -- for the plan's own scope: null = unlimited
  max_personal_rules   integer,
  max_family_members   integer,   -- includes the owner
  max_family_devices   integer,
  max_family_rules     integer,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  constraint subscription_plans_code_uq unique (code),
  constraint subscription_plans_code_chk check (code ~ '^[a-z][a-z0-9_]{1,63}$'),
  constraint subscription_plans_scope_chk check (scope_type in ('user','family')),
  constraint subscription_plans_default_chk check (not is_default or scope_type = 'user'),
  constraint subscription_plans_columns_chk check (
    (scope_type = 'user'
       and num_nonnulls(max_family_members, max_family_devices, max_family_rules) = 0)
    or (scope_type = 'family' and num_nonnulls(max_personal_devices, max_personal_rules) = 0)),
  constraint subscription_plans_positive_chk check (
    coalesce(max_personal_devices, 0) >= 0 and coalesce(max_personal_rules, 0) >= 0
    and coalesce(max_family_members, 1) >= 1 and coalesce(max_family_devices, 0) >= 0
    and coalesce(max_family_rules, 0) >= 0)
);
create unique index subscription_plans_default_uq on public.subscription_plans (scope_type)
  where is_default;

insert into public.subscription_plans
  (code, name, scope_type, is_default, max_personal_devices, max_personal_rules,
   max_family_members, max_family_devices, max_family_rules)
values
  ('free_individual',    'Free',    'user',   true,  2, 10,   null, null, null),
  ('premium_individual', 'Premium', 'user',   false, 5, null, null, null, null),
  ('family',             'Family',  'family', false, null, null, 6, 15,   null);

-- One row per owner and plan; renewals are additional payment_records (0025).
create table public.subscriptions (
  id                   uuid primary key default gen_random_uuid(),
  scope_type           text not null,
  user_id              uuid constraint subscriptions_user_fk
                         references public.profiles(id) on delete set null,
  family_id            uuid constraint subscriptions_family_fk
                         references public.families(id) on delete set null,
  plan_id              uuid not null constraint subscriptions_plan_fk
                         references public.subscription_plans(id),
  provider             text not null default 'razorpay',
  status               text not null default 'pending',
  current_period_start timestamptz,
  current_period_end   timestamptz,
  cancel_requested_at  timestamptz,
  last_failure_at      timestamptz,
  anonymized_at        timestamptz,  -- owner account deleted; row kept for payment history
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  constraint subscriptions_scope_chk check (scope_type in ('user','family')),
  constraint subscriptions_owner_xor_chk check (
    (anonymized_at is null and num_nonnulls(user_id, family_id) = 1
       and (scope_type = 'user') = (user_id is not null))
    or (anonymized_at is not null and num_nonnulls(user_id, family_id) = 0)),
  constraint subscriptions_provider_chk check (provider ~ '^[a-z][a-z0-9_]{1,29}$'),
  constraint subscriptions_status_chk
    check (status in ('pending','active','past_due','cancelled','expired'))
);
create unique index subscriptions_user_plan_uq on public.subscriptions (user_id, plan_id)
  where user_id is not null;
create unique index subscriptions_family_plan_uq on public.subscriptions (family_id, plan_id)
  where family_id is not null;
create index subscriptions_plan_idx on public.subscriptions (plan_id);
create index subscriptions_expiry_idx on public.subscriptions (status, current_period_end);

create function private.guard_subscription() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'subscriptions are retained, not deleted' using errcode = '42501';
  end if;
  -- The owner FK was nulled by account deletion.
  if tg_op = 'UPDATE' and num_nonnulls(new.user_id, new.family_id) = 0 and new.anonymized_at is null then
    new.anonymized_at := now();
    new.status := 'expired';
  end if;
  if not exists (select 1 from public.subscription_plans p
                  where p.id = new.plan_id and p.scope_type = new.scope_type) then
    raise exception 'plan scope does not match subscription scope' using errcode = '23514';
  end if;
  new.updated_at := now();
  return new;
end $$;
create trigger subscriptions_guard before insert or update or delete on public.subscriptions
  for each row execute function private.guard_subscription();
create trigger subscription_plans_set_updated_at before update on public.subscription_plans
  for each row execute function private.set_updated_at();

-- The plan in force now. Depends only on the paid period, never on a scheduled job.
-- User without a paid period: the default (free) plan. Family without one: no row (all null).
create function private.effective_plan(p_user_id uuid, p_family_id uuid)
returns public.subscription_plans
language plpgsql stable security definer set search_path = '' as $$
declare v_plan public.subscription_plans%rowtype;
begin
  select p.* into v_plan
    from public.subscriptions s join public.subscription_plans p on p.id = s.plan_id
   where s.status in ('active','past_due','cancelled') and s.current_period_end > now()
     and ((p_family_id is null and s.user_id = p_user_id)
          or (s.family_id = p_family_id and exists (
                select 1 from public.families f where f.id = p_family_id and f.status = 'active')))
   order by s.current_period_end desc limit 1;
  if v_plan.id is null and p_family_id is null then
    select * into v_plan from public.subscription_plans where scope_type = 'user' and is_default;
  end if;
  return v_plan;
end $$;

alter table public.subscription_plans enable row level security;
alter table public.subscriptions enable row level security;
revoke all on public.subscription_plans, public.subscriptions
  from public, anon, authenticated, service_role;
grant select on public.subscription_plans, public.subscriptions to authenticated, service_role;

create policy subscription_plans_select on public.subscription_plans for select to authenticated
  using (is_active);
create policy subscriptions_select on public.subscriptions for select to authenticated
  using (user_id = (select auth.uid())
         or (family_id is not null and private.has_family_role(family_id, array['owner','admin'])));

revoke all on function private.guard_subscription() from public, anon, authenticated;
revoke all on function private.effective_plan(uuid,uuid) from public, anon, authenticated;

commit;

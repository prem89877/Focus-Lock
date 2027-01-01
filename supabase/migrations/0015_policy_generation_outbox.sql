-- Purpose: transactional outbox for policy builds. Replaces the Phase 2 no-op change hook.
begin;

create table private.policy_generation_jobs (
  id                 uuid primary key default gen_random_uuid(),
  device_id          uuid not null constraint policy_generation_jobs_device_fk
                       references public.devices(id) on delete cascade,
  scope_type         text not null,
  scope_id           uuid not null,
  source             text not null,
  source_operation   text not null,
  source_rule_id     uuid,    -- no FK: the rule may already be deleted
  source_category_id uuid,
  source_revision    bigint,
  dedup_key          text not null,
  status             text not null default 'pending',
  attempts           integer not null default 0,
  max_attempts       integer not null default 8,
  next_attempt_at    timestamptz not null default now(),
  claim_token        uuid,
  claimed_by         text,
  claimed_at         timestamptz,
  lease_expires_at   timestamptz,
  completed_at       timestamptz,
  result_policy_id   uuid constraint policy_generation_jobs_result_fk
                       references public.enforcement_policies(id) on delete set null,
  error_code         text,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  constraint policy_generation_jobs_scope_chk check (scope_type in ('user','family')),
  constraint policy_generation_jobs_status_chk
    check (status in ('pending','processing','succeeded','failed','superseded','cancelled')),
  constraint policy_generation_jobs_attempts_chk check (attempts >= 0 and max_attempts >= 1),
  constraint policy_generation_jobs_error_chk
    check (error_code is null or error_code ~ '^[A-Za-z0-9_.:-]{1,64}$'),
  constraint policy_generation_jobs_lease_chk
    check (status <> 'processing' or (claim_token is not null and lease_expires_at is not null))
);
-- At most one waiting and one running job per device.
create unique index policy_generation_jobs_pending_uq
  on private.policy_generation_jobs (dedup_key) where status = 'pending';
create unique index policy_generation_jobs_processing_uq
  on private.policy_generation_jobs (device_id) where status = 'processing';
create index policy_generation_jobs_due_idx
  on private.policy_generation_jobs (next_attempt_at, created_at) where status = 'pending';
create index policy_generation_jobs_device_idx on private.policy_generation_jobs (device_id);
create index policy_generation_jobs_result_idx on private.policy_generation_jobs (result_policy_id);
create index policy_generation_jobs_status_idx on private.policy_generation_jobs (status, updated_at);

alter table private.policy_generation_jobs enable row level security;
revoke all on private.policy_generation_jobs from public, anon, authenticated, service_role;
grant select on private.policy_generation_jobs to service_role;

create trigger policy_generation_jobs_set_updated_at before update on private.policy_generation_jobs
  for each row execute function private.set_updated_at();

-- Missing or revoked devices are skipped. Repeated changes merge into the pending job.
create function private.enqueue_policy_job(
  p_device_id uuid, p_source text, p_operation text,
  p_rule_id uuid default null, p_category_id uuid default null
) returns void
language plpgsql security definer set search_path = '' as $$
begin
  insert into private.policy_generation_jobs as j
    (device_id, scope_type, scope_id, source, source_operation, source_rule_id,
     source_category_id, source_revision, dedup_key)
  select d.id,
         case when d.family_id is null then 'user' else 'family' end,
         coalesce(d.family_id, d.user_id),
         p_source, p_operation, p_rule_id, p_category_id,
         (select r.revision from public.blocking_rules r where r.id = p_rule_id),
         'device:' || d.id::text
    from public.devices d
   where d.id = p_device_id and d.status = 'active'
  on conflict (dedup_key) where status = 'pending' do update
     set scope_type = excluded.scope_type, scope_id = excluded.scope_id,
         source = excluded.source, source_operation = excluded.source_operation,
         source_rule_id = excluded.source_rule_id,
         source_category_id = excluded.source_category_id,
         source_revision = excluded.source_revision,
         attempts = 0, error_code = null, next_attempt_at = now();
end $$;

-- Runs inside the mutating transaction: the job commits or rolls back with the change.
create or replace function private.on_policy_change(
  p_source text, p_operation text, p_rule_id uuid, p_device_id uuid, p_category_id uuid
) returns void
language plpgsql security definer set search_path = '' as $$
declare v_device uuid;
begin
  -- An assignment change affects only that device.
  if p_source = 'rule_device_assignments' then
    perform private.enqueue_policy_job(p_device_id, p_source, p_operation, p_rule_id);
    return;
  end if;
  for v_device in
    select x.device_id from (
      select p_device_id as device_id where p_device_id is not null
      union
      select a.device_id from public.rule_device_assignments a where a.rule_id = p_rule_id
      union
      select a.device_id from public.rule_targets t
        join public.rule_device_assignments a on a.rule_id = t.rule_id
       where p_category_id is not null and t.category_id = p_category_id
    ) x
    order by x.device_id   -- stable lock order between concurrent writers
  loop
    perform private.enqueue_policy_job(v_device, p_source, p_operation, p_rule_id, p_category_id);
  end loop;
end $$;

-- New devices, scope changes and revocation.
create function private.capture_device_policy_change() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    insert into public.device_sync_states (device_id) values (new.id)
      on conflict (device_id) do nothing;
    perform private.enqueue_policy_job(new.id, 'devices', tg_op);
  elsif new.status = 'revoked' then
    update private.policy_generation_jobs
       set status = 'cancelled', completed_at = now(), claim_token = null, lease_expires_at = null
     where device_id = new.id and status in ('pending','processing');
    update public.device_sync_states
       set status = 'revoked', revoked_at = coalesce(new.revoked_at, now())
     where device_id = new.id;
  else
    -- Scope changed: the old target no longer belongs to this device's scope.
    update public.device_sync_states set status = 'pending', error_code = null, stale_since = null
     where device_id = new.id;
    perform private.enqueue_policy_job(new.id, 'devices', tg_op);
  end if;
  return null;
end $$;

create trigger devices_sync_capture_insert after insert on public.devices
  for each row execute function private.capture_device_policy_change();
-- "z": runs after devices_prune_rule_links (triggers fire in name order).
create trigger devices_z_sync_capture_update after update of family_id, status on public.devices
  for each row when (old.family_id is distinct from new.family_id or old.status is distinct from new.status)
  execute function private.capture_device_policy_change();

revoke all on function private.enqueue_policy_job(uuid,text,text,uuid,uuid) from public, anon, authenticated;
revoke all on function private.on_policy_change(text,text,uuid,uuid,uuid) from public, anon, authenticated;
revoke all on function private.capture_device_policy_change() from public, anon, authenticated;

commit;

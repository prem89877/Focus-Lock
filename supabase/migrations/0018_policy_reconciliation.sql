-- Purpose: queue initial builds for devices that existed before Phase 3. Changes made
-- before the outbox are not replayed one by one; each build reads the current rules.
begin;

-- p_only_missing true: only devices with no published policy. false: rebuild everything.
create function public.reconcile_policy_jobs(p_only_missing boolean default true) returns integer
language plpgsql security definer set search_path = '' as $$
declare v_device uuid; v_count integer := 0;
begin
  for v_device in
    select d.id from public.devices d
     where d.status = 'active'
       and (not coalesce(p_only_missing, true)
            or not exists (select 1 from public.enforcement_policies e where e.device_id = d.id))
     order by d.id
  loop
    insert into public.device_sync_states (device_id) values (v_device) on conflict (device_id) do nothing;
    perform private.enqueue_policy_job(v_device, 'reconciliation', 'RECONCILE');
    v_count := v_count + 1;
  end loop;
  return v_count;
end $$;

revoke all on function public.reconcile_policy_jobs(boolean) from public, anon, authenticated;
grant execute on function public.reconcile_policy_jobs(boolean) to service_role;

insert into public.device_sync_states (device_id, status, revoked_at)
select id, 'revoked', revoked_at from public.devices where status = 'revoked'
on conflict (device_id) do nothing;

select public.reconcile_policy_jobs(true);

commit;

-- Purpose: per-rule unlock policy, unlock requests (guarded state machine) and
-- append-only decision history. Functions are in 0021.
begin;

alter table public.blocking_rules
  add column unlock_mode text not null default 'cooldown',
  add column unlock_window_minutes integer not null default 15,
  add column locked_until timestamptz,
  add constraint blocking_rules_unlock_mode_chk
    check (unlock_mode in ('flexible','timed','cooldown','accountability')),
  add constraint blocking_rules_unlock_window_chk check (unlock_window_minutes between 1 and 1440),
  add constraint blocking_rules_locked_until_chk check ((unlock_mode = 'timed') = (locked_until is not null));

-- rule_id, device_id, family_id and partnership_id have no FK on purpose: history must
-- not be rewritten when those rows are deleted. Rows go away only with the requester.
create table public.unlock_requests (
  id                uuid primary key default gen_random_uuid(),
  requester_id      uuid not null constraint unlock_requests_requester_fk
                      references public.profiles(id) on delete cascade,
  rule_id           uuid not null,
  device_id         uuid not null,
  family_id         uuid,
  request_type      text not null default 'standard',
  mode              text not null,
  approval_type     text not null default 'none',
  partnership_id    uuid,
  status            text not null,
  reason_code       text not null default 'other',
  window_minutes    integer not null,
  emergency_day     date,            -- UTC day, server clock
  requested_at      timestamptz not null default now(),
  available_at      timestamptz,     -- end of cooldown
  decision_deadline timestamptz,     -- open requests expire at this time
  approved_at       timestamptz,
  unlock_expires_at timestamptz,
  closed_at         timestamptz,
  updated_at        timestamptz not null default now(),
  constraint unlock_requests_type_chk check (request_type in ('standard','emergency')),
  constraint unlock_requests_mode_chk
    check (mode in ('flexible','timed','cooldown','accountability','emergency')),
  constraint unlock_requests_approval_chk check (approval_type in ('none','partner','family')),
  constraint unlock_requests_partner_chk check ((approval_type = 'partner') = (partnership_id is not null)),
  constraint unlock_requests_status_chk check (status in
    ('pending','cooling_down','approved','rejected','expired','cancelled','revoked')),
  constraint unlock_requests_reason_chk
    check (reason_code in ('work','study','health','safety','mistake','other')),
  constraint unlock_requests_window_chk check (window_minutes between 1 and 1440),
  constraint unlock_requests_emergency_chk
    check ((request_type = 'emergency') = (emergency_day is not null)),
  constraint unlock_requests_cooldown_chk check (status <> 'cooling_down' or available_at is not null),
  constraint unlock_requests_approved_chk
    check (status <> 'approved' or (approved_at is not null and unlock_expires_at is not null))
);
-- One open request per rule and device.
create unique index unlock_requests_open_uq on public.unlock_requests (rule_id, device_id)
  where status in ('pending','cooling_down','approved');
-- One emergency unlock per user per UTC day. Refused or withdrawn requests do not count.
create unique index unlock_requests_emergency_uq on public.unlock_requests (requester_id, emergency_day)
  where request_type = 'emergency' and (approved_at is not null or status in ('pending','approved'));
create index unlock_requests_requester_idx on public.unlock_requests (requester_id, requested_at desc);
create index unlock_requests_rule_idx on public.unlock_requests (rule_id, status);
create index unlock_requests_device_idx on public.unlock_requests (device_id, status);
create index unlock_requests_family_idx on public.unlock_requests (family_id, status) where family_id is not null;
create index unlock_requests_partnership_idx on public.unlock_requests (partnership_id, status)
  where partnership_id is not null;
create index unlock_requests_expiry_idx on public.unlock_requests (status, unlock_expires_at);

create table public.unlock_decisions (
  id            uuid primary key default gen_random_uuid(),
  request_id    uuid not null constraint unlock_decisions_request_fk
                  references public.unlock_requests(id) on delete cascade,
  actor_user_id uuid,            -- no FK: history survives the actor's account
  actor_type    text not null,
  decision      text not null,
  reason_code   text,
  created_at    timestamptz not null default now(),
  constraint unlock_decisions_actor_chk check (actor_type in ('user','system')),
  constraint unlock_decisions_decision_chk check (decision in
    ('requested','approved','rejected','cancelled','expired','revoked')),
  constraint unlock_decisions_reason_chk
    check (reason_code is null or reason_code in ('work','study','health','safety','mistake','other'))
);
create index unlock_decisions_request_idx on public.unlock_decisions (request_id, created_at);
create index unlock_decisions_actor_idx on public.unlock_decisions (actor_user_id, created_at desc);

-- The state machine. Applies to every writer, including table owners.
create function private.guard_unlock_request() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    if not exists (select 1 from public.profiles where id = old.requester_id) then return old; end if;
    raise exception 'unlock history cannot be deleted' using errcode = '42501';
  end if;
  if tg_op = 'INSERT' then
    if new.status not in ('pending','cooling_down','approved') then
      raise exception 'invalid initial unlock state' using errcode = '23514';
    end if;
    return new;
  end if;
  if row(new.id, new.requester_id, new.rule_id, new.device_id, new.family_id, new.request_type,
         new.mode, new.approval_type, new.partnership_id, new.reason_code, new.window_minutes,
         new.requested_at)
     is distinct from
     row(old.id, old.requester_id, old.rule_id, old.device_id, old.family_id, old.request_type,
         old.mode, old.approval_type, old.partnership_id, old.reason_code, old.window_minutes,
         old.requested_at) then
    raise exception 'unlock request details are immutable' using errcode = '23514';
  end if;
  if not ((old.status = 'pending' and new.status in ('approved','rejected','cancelled','expired'))
       or (old.status = 'cooling_down' and new.status in ('approved','cancelled','expired','revoked'))
       or (old.status = 'approved' and new.status in ('expired','revoked'))) then
    raise exception 'invalid unlock transition % -> %', old.status, new.status using errcode = '23514';
  end if;
  if old.status = 'cooling_down' and new.status = 'approved' and now() < old.available_at then
    raise exception 'cooldown has not ended' using errcode = '23514';
  end if;
  new.updated_at := now();
  return new;
end $$;

-- Every insert and transition appends history, audits it, and queues a policy build
-- whenever the device's effective policy changes.
create function private.record_unlock_transition() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_decision text; v_reason text; v_actor uuid; v_effective boolean;
begin
  if tg_op = 'INSERT' then
    insert into public.unlock_decisions (request_id, actor_user_id, actor_type, decision, reason_code)
    values (new.id, auth.uid(), case when auth.uid() is null then 'system' else 'user' end,
            'requested', new.reason_code);
    perform private.record_audit_event('unlock.requested', 'unlock_request', new.id, new.family_id,
      jsonb_build_object('rule_id', new.rule_id, 'device_id', new.device_id,
        'request_type', new.request_type, 'mode', new.mode));
    if new.status <> 'approved' then return null; end if;
    v_decision := 'approved';
    v_effective := true;
  else
    v_decision := new.status;
    v_effective := new.status = 'approved'
      or (old.status = 'approved' and new.status in ('expired','revoked'));
  end if;

  v_actor := case when v_decision = 'expired' then null else auth.uid() end;
  v_reason := nullif(current_setting('focuslock.reason', true), '');
  insert into public.unlock_decisions (request_id, actor_user_id, actor_type, decision, reason_code)
  values (new.id, v_actor, case when v_actor is null then 'system' else 'user' end, v_decision, v_reason);
  perform private.record_audit_event('unlock.' || v_decision, 'unlock_request', new.id, new.family_id,
    jsonb_build_object('rule_id', new.rule_id, 'device_id', new.device_id,
      'request_type', new.request_type, 'mode', new.mode),
    case when v_actor is null then 'system' else 'user' end);
  if v_effective then
    perform private.enqueue_policy_job(new.device_id, 'unlock_requests', v_decision, new.rule_id);
  end if;
  return null;
end $$;

create function private.block_decision_mutation() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE'
     and not exists (select 1 from public.unlock_requests where id = old.request_id) then
    return old;
  end if;
  raise exception 'unlock decisions are append-only' using errcode = '42501';
end $$;

create trigger unlock_requests_guard before insert or update or delete on public.unlock_requests
  for each row execute function private.guard_unlock_request();
create trigger unlock_requests_history after insert or update of status on public.unlock_requests
  for each row execute function private.record_unlock_transition();
create trigger unlock_decisions_append_only before update or delete on public.unlock_decisions
  for each row execute function private.block_decision_mutation();
create trigger unlock_decisions_no_truncate before truncate on public.unlock_decisions
  for each statement execute function private.block_decision_mutation();

alter table public.unlock_requests enable row level security;
alter table public.unlock_decisions enable row level security;
revoke all on public.unlock_requests, public.unlock_decisions
  from public, anon, authenticated, service_role;
-- Writes happen only inside definer functions.
grant select on public.unlock_requests, public.unlock_decisions to authenticated, service_role;

-- Approvers do not read these tables; they use list_unlock_requests_for_approval().
create policy unlock_requests_select_own on public.unlock_requests for select to authenticated
  using (requester_id = (select auth.uid()));
create policy unlock_decisions_select on public.unlock_decisions for select to authenticated
  using (actor_user_id = (select auth.uid())
         or exists (select 1 from public.unlock_requests r
                    where r.id = unlock_decisions.request_id and r.requester_id = (select auth.uid())));

revoke all on function private.guard_unlock_request() from public, anon, authenticated;
revoke all on function private.record_unlock_transition() from public, anon, authenticated;
revoke all on function private.block_decision_mutation() from public, anon, authenticated;

commit;

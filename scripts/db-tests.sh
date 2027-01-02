#!/usr/bin/env bash
# Runs supabase/tests and concurrency checks on a throwaway local PostgreSQL (15+) cluster.
# It listens on a private Unix socket only and never connects to Supabase.
set -euo pipefail
cd "$(dirname "$0")/.."

BIN="$(dirname "$(command -v initdb || ls /usr/lib/postgresql/*/bin/initdb | sort -V | tail -1)")"
WORK="$(mktemp -d)"
cleanup() {
  "$BIN/pg_ctl" -D "$WORK/data" -m immediate stop >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT

"$BIN/initdb" -D "$WORK/data" -U postgres >"$WORK/init.log" 2>&1
"$BIN/pg_ctl" -D "$WORK/data" -o "-k $WORK -c listen_addresses=''" -l "$WORK/server.log" -w start >/dev/null
export PGHOST="$WORK" PGPORT=5432 PGUSER=postgres
q() { "$BIN/psql" -X -q -v ON_ERROR_STOP=1 "$@"; }

"$BIN/createdb" base
q -d base -f supabase/tests/local/000_supabase_stub.sql >/dev/null
for migration in supabase/migrations/*.sql; do
  q -d base -f "$migration" >/dev/null 2>"$WORK/err" || { echo "MIGRATION FAILED: $migration"; cat "$WORK/err"; exit 1; }
done

failed=0
for test in supabase/tests/0*.sql; do
  db="t_$(basename "$test" .sql | cut -c1-3)"
  "$BIN/createdb" -T base "$db"
  if q -d "$db" -f "$test" >"$WORK/out" 2>&1; then
    echo "PASS $(basename "$test") ($(grep -c 'NOTICE:  ok' "$WORK/out") checks)"
  else
    echo "FAIL $(basename "$test")"
    grep -E 'ERROR|FAIL' "$WORK/out" | head -5
    failed=1
  fi
done

# ---- Concurrency: committed data, parallel sessions released together ----
"$BIN/createdb" -T base conc
Q() { q -d conc -At "$@"; }
USER_A='00000000-0000-0000-0000-0000000000a1'
USER_B='00000000-0000-0000-0000-0000000000b1'
login() { echo "set role authenticated; select set_config('request.jwt.claims', '{\"sub\":\"$1\"}', false);"; }
SECRET="sha256(convert_to('conc','UTF8'))"

Q >/dev/null <<SQL
insert into auth.users (id, email, email_confirmed_at) values
 ('$USER_A','a@test.invalid',now()), ('$USER_B','b@test.invalid',now());
$(login "$USER_A")
select set_config('t.dev', public.register_device('windows','conc')::text, false);
select set_config('t.r1', public.create_blocking_rule('one')::text, false);
select set_config('t.r2', public.create_blocking_rule('two')::text, false);
select public.assign_rule_to_device(current_setting('t.r1')::uuid, current_setting('t.dev')::uuid);
select public.assign_rule_to_device(current_setting('t.r2')::uuid, current_setting('t.dev')::uuid);
set role service_role;
select public.issue_device_credential(current_setting('t.dev')::uuid, $SECRET);
select public.record_payment_order('premium_individual','$USER_A',null,'$USER_A','conc_o',100,'INR','conc-idem-key');
SQL
DEV=$(Q -c "select id from public.devices limit 1")
R1=$(Q -c "select id from public.blocking_rules where name = 'one'")
R2=$(Q -c "select id from public.blocking_rules where name = 'two'")

# parallel <name> <count> <function printing the SQL for worker n>
parallel() {
  local name=$1 count=$2 sql=$3 n pids=()
  rm -f "$WORK/$name".*
  Q -c "select pg_advisory_lock(1); select pg_sleep(2);" >/dev/null &
  local holder=$!
  sleep 0.5
  for n in $(seq 1 "$count"); do
    { echo "select pg_advisory_lock_shared(1);"; "$sql" "$n"; } | Q >"$WORK/$name.$n" 2>&1 &
    pids+=($!)
  done
  wait "$holder"
  for n in "${pids[@]}"; do wait "$n" || true; done
}
check() {
  if [ "$2" = "$3" ]; then echo "PASS concurrency: $1"; else echo "FAIL concurrency: $1 (expected $3, got $2)"; failed=1; fi
}
errors() { cat "$WORK/$1".* | grep -cE 'deadlock detected|could not serialize' || true; }

BATCH=$(Q -c "select jsonb_agg(jsonb_build_object('client_event_id', gen_random_uuid(), 'event_type','block_attempt',
  'event_code','blocked','rule_id','$R1')) from generate_series(1,50)")
ingest() { echo "set role service_role; select public.ingest_device_activity($SECRET, '$BATCH'::jsonb);"; }
parallel ingest 8 ingest
check "replayed batch stored once" "$(Q -c "select count(*) from public.activity_logs where event_type='block_attempt'")" 50
check "statistics counted once" "$(Q -c "select sum(blocked_attempts) from public.daily_usage_stats")" 50
check "ingest without deadlock" "$(errors ingest)" 0

emergency() {
  local rule=$R1
  if [ $(($1 % 2)) = 0 ]; then rule=$R2; fi
  echo "$(login "$USER_A") select public.create_unlock_request('$rule','$DEV','emergency');"
}
parallel emergency 8 emergency
check "one emergency unlock per day" "$(Q -c "select count(*) from public.unlock_requests where request_type='emergency'")" 1

webhook() {
  echo "set role service_role; select public.process_payment_webhook('conc_ev','payment.captured',sha256('conc'),true,
    now(),'conc_o','pay_conc','captured',100,'INR',now() + interval '30 days');"
}
parallel webhook 8 webhook
check "duplicate webhook applied once" "$(cat "$WORK"/webhook.* | grep -cx applied || true)" 1
check "other webhook copies are duplicates" "$(cat "$WORK"/webhook.* | grep -cx duplicate || true)" 7

device() { echo "$(login "$USER_B") select public.register_device('android','d$1');"; }
parallel device 8 device
check "device quota holds" "$(Q -c "select count(*) from public.devices where user_id='$USER_B'")" 2

Q -c "insert into public.activity_logs (user_id, event_type, event_code, occurred_at)
  select '$USER_A','security','old', now() - interval '91 days' from generate_series(1,5000)" >/dev/null
purge() { echo "set role service_role; select public.purge_expired_activity(2000); select public.purge_expired_activity(2000);"; }
parallel purge 4 purge
check "parallel purge removes all expired rows" "$(Q -c "select count(*) from public.activity_logs where event_code='old'")" 0
check "purge without errors" "$(cat "$WORK"/purge.* | grep -c ERROR || true)" 0

exit "$failed"

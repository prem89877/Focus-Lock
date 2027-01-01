-- Purpose: final hardening. Removes any PUBLIC/anon execute right, then refuses to commit if a
-- security invariant of this project does not hold. No extension is required (PostgreSQL 15+).
begin;

do $$
declare r record;
begin
  for r in
    select p.oid::regprocedure::text as sig
      from pg_catalog.pg_proc p
     where p.pronamespace in ('public'::regnamespace, 'private'::regnamespace)
       and p.prokind = 'f'
       and not exists (select 1 from pg_catalog.pg_depend d
                        where d.classid = 'pg_catalog.pg_proc'::regclass
                          and d.objid = p.oid and d.deptype = 'e')
  loop
    execute format('revoke all on function %s from public, anon', r.sig);
  end loop;
end $$;

do $$
declare v text;
begin
  if current_setting('server_version_num')::int < 150000 then
    raise exception 'PostgreSQL 15 or newer is required';
  end if;

  select string_agg(c.oid::regclass::text, ', ') into v
    from pg_catalog.pg_class c
   where c.relnamespace in ('public'::regnamespace, 'private'::regnamespace)
     and c.relkind in ('r','p') and not c.relrowsecurity;
  if v is not null then raise exception 'RLS disabled on: %', v; end if;

  select string_agg(c.oid::regclass::text, ', ') into v
    from pg_catalog.pg_class c
   where c.relnamespace in ('public'::regnamespace, 'private'::regnamespace)
     and c.relkind in ('r','p','v','m')
     and (has_table_privilege('anon', c.oid, 'select,insert,update,delete,truncate,references,trigger')
          or has_any_column_privilege('anon', c.oid, 'select,insert,update,references'));
  if v is not null then raise exception 'anon has privileges on: %', v; end if;

  select string_agg(c.oid::regclass::text, ', ') into v
    from pg_catalog.pg_class c
   where c.relnamespace = 'private'::regnamespace and c.relkind in ('r','p','v','m')
     and (has_table_privilege('authenticated', c.oid, 'select,insert,update,delete')
          or has_any_column_privilege('authenticated', c.oid, 'select,insert,update'));
  if v is not null then raise exception 'authenticated can reach private tables: %', v; end if;

  select string_agg(p.oid::regprocedure::text, ', ') into v
    from pg_catalog.pg_proc p
   where p.pronamespace in ('public'::regnamespace, 'private'::regnamespace) and p.prosecdef
     and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%');
  if v is not null then raise exception 'SECURITY DEFINER without fixed search_path: %', v; end if;
end $$;

commit;

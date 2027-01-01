-- Purpose: private schema, baseline grants, shared trigger helper. Run as "postgres".
begin;

create schema private;
revoke all on schema private from public, anon, authenticated;
-- USAGE only: RLS policies must be able to call helper functions.
-- "private" must NOT be added to the Data API exposed schemas.
grant usage on schema private to authenticated, service_role;

-- Nothing is exposed unless a later migration grants it.
alter default privileges for role postgres in schema public revoke all on tables from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on sequences from anon, authenticated;
alter default privileges for role postgres in schema public revoke execute on functions from anon, authenticated;
alter default privileges for role postgres revoke execute on functions from public;

create function private.set_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end $$;
revoke all on function private.set_updated_at() from public, anon, authenticated;

commit;

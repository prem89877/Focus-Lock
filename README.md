# FocusLock database: Phases 1-2

Phase 1: identity, family, platforms, devices, base audit.
Phase 2: blocking categories, rules, targets, device assignments, schedules.

**Status: no SQL has been run on Supabase.** Tests pass on a disposable local PostgreSQL 18
with the local auth stub. They have not been run on Supabase.

## Apply (only after review and approval)
1. Use a fresh Supabase project or branch first.
2. SQL Editor (role postgres): run `supabase/migrations/` files one by one in number order.
   psql in the same order also works.
3. Settings > API: exposed schemas must NOT include `private`.
4. Auth: enable Email and Google providers.
5. Run `supabase/tests/001_phase1_tests.sql` and `002_phase2_tests.sql` with psql on a
   disposable database. `supabase/tests/local/` is for plain local Postgres only, never for Supabase.

If a file fails, its transaction rolls back; fix with review before continuing.

See `docs/` for manifest, ERD, schema reference and security decisions.

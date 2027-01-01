# FocusLock database: Phase 1

Core identity, family, platforms, devices and base audit.

**Status: SQL was NOT executed. Tests are supplied but NOT run.**

## Apply (only after review and approval)
1. Use a fresh Supabase project or branch first.
2. SQL Editor (role postgres): run `supabase/migrations/` files one by one in number order.
   psql in the same order also works.
3. Settings > API: exposed schemas must NOT include `private`.
4. Auth: enable Email and Google providers.
5. Run `supabase/tests/001_phase1_tests.sql` with psql on a disposable database.
   `supabase/tests/local/` is for plain local Postgres only, never for Supabase.

If a file fails, its transaction rolls back; fix with review before continuing.

See `docs/` for manifest, ERD, schema reference and security decisions.

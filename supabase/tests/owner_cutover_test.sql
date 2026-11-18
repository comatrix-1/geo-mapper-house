-- RETIRED: cutover_owner() function was removed in 20261115000001_supabase_auth_only.sql.
-- This file is kept so test history is not rewritten.

begin;

create extension if not exists pgtap with schema extensions;

select plan(0);

select * from finish();

rollback;
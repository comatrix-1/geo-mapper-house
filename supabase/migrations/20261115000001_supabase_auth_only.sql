-- Supabase Auth only: simplifies auth_config to use Supabase Auth exclusively,
-- drops Firebase-specific columns, and simplifies the owner identity functions
-- to call auth.uid() directly.

-- Drop the firebase_project_id column (may not exist if Phase 1 never ran)
alter table app_private.auth_config drop column if exists firebase_project_id;

-- Tighten the check constraint so 'firebase' is no longer a valid value.
-- The column default and existing row are updated below.
alter table app_private.auth_config
  drop constraint if exists auth_config_owner_source_check;
alter table app_private.auth_config
  add constraint auth_config_owner_source_check
    check (owner_source = 'supabase_auth');
alter table app_private.auth_config
  alter column owner_source set default 'supabase_auth';

-- Ensure the singleton row exists and is set to 'supabase_auth'
insert into app_private.auth_config (singleton, owner_source)
values (true, 'supabase_auth')
on conflict (singleton) do update
  set owner_source = 'supabase_auth', updated_at = now();

comment on column app_private.auth_config.owner_source is
  'Which identity the token subject resolves to. "supabase_auth" only.';

-- Simplify current_owner_id() to call auth.uid() directly
create or replace function app_private.current_owner_id()
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select nullif(auth.uid()::text, '')
$$;

-- Simplify current_storage_owner_id() — Storage paths are rooted at the
-- Supabase Auth user id now that Firebase is gone
create or replace function app_private.current_storage_owner_id()
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select nullif(auth.uid()::text, '')
$$;

revoke all on function app_private.current_owner_id() from public;
revoke all on function app_private.current_storage_owner_id() from public;
grant execute on function app_private.current_owner_id() to authenticated;
grant execute on function app_private.current_storage_owner_id() to authenticated;

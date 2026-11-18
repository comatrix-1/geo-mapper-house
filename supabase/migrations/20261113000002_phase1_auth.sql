-- RETIRED: Phase 1 Firebase-token auth. Superseded by
-- 20261115000001_supabase_auth_only.sql which simplifies
-- current_owner_id() to use auth.uid() directly.
-- This file is kept so migration history is not rewritten.

create table if not exists app_private.auth_config (
  singleton boolean primary key default true check (singleton),
  -- Which identity the token subject resolves to. 'firebase' until the owner
  -- cutover transaction flips it to 'supabase_auth'.
  owner_source text not null default 'firebase'
    check (owner_source in ('firebase', 'supabase_auth')),
  firebase_project_id text,
  updated_at timestamptz not null default now()
);

insert into app_private.auth_config (singleton) values (true)
  on conflict (singleton) do nothing;

comment on column app_private.auth_config.firebase_project_id is
  'Firebase project id accepted by Phase 1 RLS. Set it with: update app_private.auth_config set firebase_project_id = ''<project-id>''. When null every request is denied.';

/**
 * Owner id of the current request, or null when the request must not be
 * authorized.
 *
 * 'firebase' accepts only a token from the configured Firebase project, with
 * the owner's trusted `authenticated` role claim, and returns its text `sub`
 * (a Firebase UID is not a UUID). 'supabase_auth' returns the Supabase Auth
 * user id. The mode lives in the private config table so the cutover switches
 * identity in the same transaction that moves ownership.
 */
create or replace function app_private.current_owner_id()
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  cfg app_private.auth_config;
begin
  select * into cfg from app_private.auth_config where singleton;
  if cfg is null then
    return null;
  end if;

  if cfg.owner_source = 'firebase' then
    if cfg.firebase_project_id is null
       or auth.jwt() ->> 'iss' is distinct from 'https://securetoken.google.com/' || cfg.firebase_project_id
       or auth.jwt() ->> 'aud' is distinct from cfg.firebase_project_id
       or auth.jwt() ->> 'role' is distinct from 'authenticated' then
      return null;
    end if;
    return nullif(auth.jwt() ->> 'sub', '');
  end if;

  if cfg.owner_source = 'supabase_auth' then
    return nullif(auth.uid()::text, '');
  end if;

  return null;
end;
$$;

/**
 * UID that Storage object paths are rooted at. This stays the Firebase UID for
 * the object's lifetime: in Phase 1 it comes from the token itself, and after
 * the cutover it comes from trusted Supabase app_metadata.
 */
create or replace function app_private.current_storage_owner_id()
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  cfg app_private.auth_config;
begin
  select * into cfg from app_private.auth_config where singleton;
  if cfg is null then
    return null;
  end if;

  if cfg.owner_source = 'firebase' then
    return app_private.current_owner_id();
  end if;

  if cfg.owner_source = 'supabase_auth' then
    return nullif(auth.jwt() -> 'app_metadata' ->> 'firebase_uid', '');
  end if;

  return null;
end;
$$;

revoke all on function app_private.current_owner_id() from public;
revoke all on function app_private.current_storage_owner_id() from public;
grant execute on function app_private.current_owner_id() to authenticated;
grant execute on function app_private.current_storage_owner_id() to authenticated;

-- --- Workspace row access -------------------------------------------------

alter table public.layers enable row level security;
alter table public.map_objects enable row level security;

drop policy if exists "layers: owner reads" on public.layers;
create policy "layers: owner reads" on public.layers
  for select to authenticated
  using (user_id = app_private.current_owner_id());

drop policy if exists "layers: owner inserts" on public.layers;
create policy "layers: owner inserts" on public.layers
  for insert to authenticated
  with check (user_id = app_private.current_owner_id());

drop policy if exists "layers: owner updates" on public.layers;
create policy "layers: owner updates" on public.layers
  for update to authenticated
  using (user_id = app_private.current_owner_id())
  with check (user_id = app_private.current_owner_id());

drop policy if exists "layers: owner deletes" on public.layers;
create policy "layers: owner deletes" on public.layers
  for delete to authenticated
  using (user_id = app_private.current_owner_id());

drop policy if exists "map objects: owner reads" on public.map_objects;
create policy "map objects: owner reads" on public.map_objects
  for select to authenticated
  using (user_id = app_private.current_owner_id());

drop policy if exists "map objects: owner inserts" on public.map_objects;
create policy "map objects: owner inserts" on public.map_objects
  for insert to authenticated
  with check (user_id = app_private.current_owner_id());

drop policy if exists "map objects: owner updates" on public.map_objects;
create policy "map objects: owner updates" on public.map_objects
  for update to authenticated
  using (user_id = app_private.current_owner_id())
  with check (user_id = app_private.current_owner_id());

drop policy if exists "map objects: owner deletes" on public.map_objects;
create policy "map objects: owner deletes" on public.map_objects
  for delete to authenticated
  using (user_id = app_private.current_owner_id());

-- --- Storage --------------------------------------------------------------

-- Public bucket: saved map objects persist getPublicUrl() results. Writes and
-- object metadata stay restricted to the owner's users/<uid>/... prefix.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('map-images', 'map-images', true, 10485760, array['image/*'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "map images: owner reads metadata" on storage.objects;
create policy "map images: owner reads metadata" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'map-images'
    and coalesce((storage.foldername(name))[1], '') = 'users'
    and (storage.foldername(name))[2] = app_private.current_storage_owner_id()
  );

drop policy if exists "map images: owner uploads" on storage.objects;
create policy "map images: owner uploads" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'map-images'
    and coalesce((storage.foldername(name))[1], '') = 'users'
    and (storage.foldername(name))[2] = app_private.current_storage_owner_id()
  );

drop policy if exists "map images: owner updates" on storage.objects;
create policy "map images: owner updates" on storage.objects
  for update to authenticated
  using (
    bucket_id = 'map-images'
    and coalesce((storage.foldername(name))[1], '') = 'users'
    and (storage.foldername(name))[2] = app_private.current_storage_owner_id()
  )
  with check (
    bucket_id = 'map-images'
    and coalesce((storage.foldername(name))[1], '') = 'users'
    and (storage.foldername(name))[2] = app_private.current_storage_owner_id()
  );

drop policy if exists "map images: owner deletes" on storage.objects;
create policy "map images: owner deletes" on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'map-images'
    and coalesce((storage.foldername(name))[1], '') = 'users'
    and (storage.foldername(name))[2] = app_private.current_storage_owner_id()
  );

-- Phase 2 access control: authentication moves to Supabase Auth.
--
-- Workspace ownership becomes the Supabase Auth user id, and every Storage
-- object keeps its users/<Firebase UID>/... path, so Storage authorizes through
-- the trusted `app_metadata.firebase_uid` claim (server-controlled metadata)
-- rather than the token subject.
--
-- Applying this migration does not change the active identity on its own: the
-- cutover function below flips app_private.auth_config.owner_source when the
-- owner's rows are actually remapped, so Phase 1 keeps working until that
-- quiet-window step runs.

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

revoke all on function app_private.current_storage_owner_id() from public;
grant execute on function app_private.current_storage_owner_id() to authenticated;

-- Recreate the Storage policies with the trusted-claim mapping in place. They
-- call current_storage_owner_id(), which reads app_metadata.firebase_uid once
-- the owner is cut over; app_metadata is only writable by the Admin API.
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

/**
 * Admin-only owner cutover.
 *
 * Records the existing Firebase UID as trusted app metadata on the Supabase
 * Auth user, moves that owner's layers and objects onto the Supabase user id,
 * and switches token identity to Supabase Auth — all in one transaction.
 * Rerunning it is a no-op: once no rows carry the Firebase UID it reports the
 * already-migrated counts, reasserts the metadata, and leaves the mode on.
 */
create or replace function app_private.cutover_owner(
  p_firebase_uid text,
  p_auth_user_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner_id text := p_auth_user_id::text;
  v_existing_layers integer;
  v_existing_objects integer;
  v_layers integer;
  v_objects integer;
begin
  if nullif(p_firebase_uid, '') is null then
    raise exception 'firebase uid is required';
  end if;

  if not exists (select 1 from auth.users where id = p_auth_user_id) then
    raise exception 'supabase auth user % not found', p_auth_user_id;
  end if;

  select count(*) into v_existing_layers
    from public.layers where user_id = p_firebase_uid;
  select count(*) into v_existing_objects
    from public.map_objects where user_id = p_firebase_uid;

  -- Idempotent rerun: everything already belongs to the Supabase user.
  if v_existing_layers = 0 and v_existing_objects = 0 then
    select count(*) into v_layers
      from public.layers where user_id = v_owner_id;
    select count(*) into v_objects
      from public.map_objects where user_id = v_owner_id;

    update auth.users
       set raw_app_meta_data =
             coalesce(raw_app_meta_data, '{}'::jsonb)
             || jsonb_build_object('firebase_uid', p_firebase_uid)
     where id = p_auth_user_id;

    update app_private.auth_config
       set owner_source = 'supabase_auth', updated_at = now()
     where singleton;

    return jsonb_build_object(
      'firebase_uid', p_firebase_uid,
      'auth_user_id', p_auth_user_id,
      'layers', v_layers,
      'objects', v_objects,
      'already_migrated', true
    );
  end if;

  -- Refuse to merge into a workspace that already has rows: that state means
  -- the mapping was pointed at the wrong account.
  if exists (select 1 from public.layers where user_id = v_owner_id)
     or exists (select 1 from public.map_objects where user_id = v_owner_id) then
    raise exception 'supabase user % already owns workspace rows', p_auth_user_id;
  end if;

  update auth.users
     set raw_app_meta_data =
           coalesce(raw_app_meta_data, '{}'::jsonb)
           || jsonb_build_object('firebase_uid', p_firebase_uid)
   where id = p_auth_user_id;

  -- Composite keys and the layer foreign key are deferred, so both tables can
  -- be re-keyed inside this transaction without an intermediate FK violation.
  update public.layers
     set user_id = v_owner_id
   where user_id = p_firebase_uid;

  update public.map_objects
     set user_id = v_owner_id
   where user_id = p_firebase_uid;

  update app_private.auth_config
     set owner_source = 'supabase_auth', updated_at = now()
   where singleton;

  select count(*) into v_layers
    from public.layers where user_id = v_owner_id;
  select count(*) into v_objects
    from public.map_objects where user_id = v_owner_id;

  return jsonb_build_object(
    'firebase_uid', p_firebase_uid,
    'auth_user_id', p_auth_user_id,
    'layers', v_layers,
    'objects', v_objects,
    'already_migrated', false
  );
end;
$$;

revoke all on function app_private.cutover_owner(text, uuid) from public;
grant execute on function app_private.cutover_owner(text, uuid) to service_role;

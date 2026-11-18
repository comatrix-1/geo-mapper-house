-- Phase 2 policy tests: Supabase Auth access, owner isolation, and Storage path ownership.
--
-- Uses Supabase Auth JWT with a plain `sub` UUID claim. No Firebase project
-- ID or custom claims needed since owner_source is permanently 'supabase_auth'.

begin;

create extension if not exists pgtap with schema extensions;

select plan(6);

-- Set up Supabase Auth user as the current session user
select set_config(
  'request.jwt.claims',
  jsonb_build_object(
    'sub', 'supabase-owner-uuid',
    'role', 'authenticated'
  )::text,
  false
);

set local role authenticated;

select is(
  (select count(*)::int from public.layers),
  1,
  'the owner sees their own layers'
);
select is(
  (select count(*)::int from public.map_objects),
  1,
  'the owner sees their own objects'
);

select lives_ok(
  $$ insert into public.layers (id, user_id, name, sort_order) values ('owner-layer-2', 'supabase-owner-uuid', 'Mine', 1) $$,
  'the owner can insert their own layer'
);

select lives_ok(
  $$ insert into storage.objects (bucket_id, name) values ('map-images', 'users/supabase-owner-uuid/mapImages/o1/map.png') $$,
  'the owner can write Storage paths under their UID'
);

select throws_ok(
  $$ insert into storage.objects (bucket_id, name) values ('map-images', 'users/other-uuid/mapImages/o1/map.png') $$,
  '42501',
  null,
  'Storage rejects writes under another user UID'
);

reset role;

-- --- Another Supabase Auth user ------------------------------------------------

select set_config(
  'request.jwt.claims',
  jsonb_build_object(
    'sub', 'supabase-stranger-uuid',
    'role', 'authenticated'
  )::text,
  false
);

set local role authenticated;

select is(
  (select count(*)::int from public.layers),
  1,
  'another Supabase Auth user sees only its own layers'
);

select throws_ok(
  $$ insert into public.layers (id, user_id, name, sort_order) values ('stolen', 'supabase-owner-uuid', 'Stolen', 5) $$,
  '42501',
  'a user cannot insert a layer for another owner'
);

reset role;

-- --- Tokens that must not be trusted -------------------------------------

select set_config(
  'request.jwt.claims',
  jsonb_build_object(
    'sub', 'supabase-owner-uuid',
    'role', 'authenticated'
  )::text,
  false
);

set local role authenticated;
select is(
  (select count(*)::int from public.layers),
  0,
  'an unconfigured session denies every request'
);
reset role;

select * from finish();

rollback;
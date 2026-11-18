-- Ordering and replacement behavior of the workspace functions.
--
-- Claims are set as the database owner so these assertions exercise the
-- function logic; row visibility is covered by workspace_rls_test.sql.

begin;

create extension if not exists pgtap with schema extensions;

select plan(20);

-- Set up with supabase_auth as the only allowed owner_source
insert into app_private.auth_config (singleton, owner_source)
values (true, 'supabase_auth')
on conflict (singleton) do update
  set owner_source = excluded.owner_source;

-- Set up Supabase Auth user session
select set_config(
  'request.jwt.claims',
  jsonb_build_object(
    'sub', 'fb-owner',
    'role', 'authenticated'
  )::text,
  false
);

insert into public.layers (id, user_id, name, visible, style, sort_order) values
  ('l1', 'fb-owner', 'Layer 1', true, '{"borderColor":"#f00"}', 0),
  ('l2', 'fb-owner', 'Layer 2', true, '{}', 1),
  ('l3', 'fb-owner', 'Layer 3', true, '{}', 2);

insert into public.map_objects (id, user_id, layer_id, type, title, description, sort_order, payload) values
  ('o1', 'fb-owner', 'l1', 'point', 'a', '', 0, '{"position":{"lat":1,"lng":2}}'),
  ('o2', 'fb-owner', 'l1', 'point', 'b', '', 1, '{}'),
  ('o3', 'fb-owner', 'l1', 'point', 'c', '', 2, '{}'),
  ('o4', 'fb-owner', 'l2', 'point', 'd', '', 0, '{}');

select has_table('public', 'layers', 'layers table exists');
select has_table('public', 'map_objects', 'map_objects table exists');
select has_pk('public', 'layers', 'layers has a primary key');
select has_pk('public', 'map_objects', 'map_objects has a primary key');
select fk_ok(
  'public', 'map_objects', array['user_id', 'layer_id'],
  'public', 'layers', array['user_id', 'id'],
  'objects reference layers by owner and layer'
);

-- --- Layer order ----------------------------------------------------------

select public.reorder_layers('l3', 'l1');

select is(
  (select array_agg(id order by sort_order) from public.layers where user_id = 'fb-owner'),
  array['l3', 'l1', 'l2'],
  'reorder_layers puts the dragged layer in the target position'
);

select throws_ok(
  $$ select public.reorder_layers('l1', 'missing') $$,
  'P0002',
  'layer not found',
  'reorder_layers rejects an unknown layer'
);

select is(
  (select array_agg(id order by sort_order) from public.layers where user_id = 'fb-owner'),
  array['l3', 'l1', 'l2'],
  'a rejected layer reorder leaves positions unchanged'
);

select set_config('request.jwt.claims', '', false);
select throws_ok(
  $$ select public.reorder_layers('l3', 'l1') $$,
  '42501',
  'not authenticated',
  'reorder_layers refuses an unauthenticated caller'
);

select set_config(
  'request.jwt.claims',
  jsonb_build_object(
    'sub', 'fb-owner',
    'role', 'authenticated'
  )::text,
  false
);

-- --- Object order ---------------------------------------------------------

select public.reorder_objects('l1', 'o3', 0);

select is(
  (select array_agg(id order by sort_order) from public.map_objects where user_id = 'fb-owner' and layer_id = 'l1'),
  array['o3', 'o1', 'o2'],
  'reorder_objects moves an object to the requested index'
);

select public.move_object('o2', 'l2');

select is(
  (select array_agg(id order by sort_order) from public.map_objects where user_id = 'fb-owner' and layer_id = 'l2'),
  array['o4', 'o2'],
  'move_object appends to the target layer'
);

select is(
  (select array_agg(id order by sort_order) from public.map_objects where user_id = 'fb-owner' and layer_id = 'l1'),
  array['o3', 'o1'],
  'move_object closes the gap in the source layer'
);

select public.move_object('o4', 'l1', 1);

select is(
  (select array_agg(id order by sort_order) from public.map_objects where user_id = 'fb-owner' and layer_id = 'l1'),
  array['o3', 'o4', 'o1'],
  'move_object inserts at the requested target index'
);

select is(
  (select array_agg(id order by sort_order) from public.map_objects where user_id = 'fb-owner' and layer_id = 'l2'),
  array['o2'],
  'the target layer is renumbered after an indexed move'
);

select is(
  (select array_agg(sort_order order by sort_order) from public.map_objects where user_id = 'fb-owner' and layer_id = 'l1'),
  array[0, 1, 2],
  'object positions stay contiguous after moves'
);

set constraints layers_owner_order_key immediate;
select throws_ok(
  $$ insert into public.layers (id, user_id, name, sort_order) values ('dup', 'fb-owner', 'Duplicate', 0) $$,
  '23505',
  null,
  'duplicate layer positions are rejected'
);
set constraints layers_owner_order_key deferred;

-- --- Full workspace replacement -------------------------------------------

select public.replace_workspace(
  '[{"id":"nl1","name":"Only layer","visible":false,"style":{"borderColor":"#0f0"},"sort_order":0}]'::jsonb,
  '[{"id":"no1","layer_id":"nl1","type":"circle","title":"c","description":"","sort_order":0,"payload":{"radius":5}}]'::jsonb
);

select is(
  (select count(*)::int from public.layers where user_id = 'fb-owner'),
  1,
  'replace_workspace leaves exactly the supplied layers'
);
select is(
  (select count(*)::int from public.map_objects where user_id = 'fb-owner'),
  1,
  'replace_workspace leaves exactly the supplied objects'
);
select is(
  (select payload ->> 'radius' from public.map_objects where id = 'no1'),
  '5',
  'replace_workspace preserves object payloads'
);
select is(
  (select count(*)::int from public.layers where id = 'l1'),
  0,
  'replace_workspace removes omitted layers'
);

set constraints map_objects_layer_fkey immediate;
select throws_ok(
  $$ select public.replace_workspace(
       '[]'::jsonb,
       '[{"id":"bad","layer_id":"missing","type":"point","sort_order":0,"payload":{}}]'::jsonb
     ) $$,
  '23503',
  null,
  'replace_workspace rejects an object whose layer is not supplied'
);
set constraints map_objects_layer_fkey deferred;

select is(
  (select array_agg(id order by sort_order) from public.layers where user_id = 'fb-owner'),
  array['nl1'],
  'a rejected replacement rolls back to the previous workspace'
);

select public.replace_workspace('[]'::jsonb, '[]'::jsonb);

select is(
  (select count(*)::int from public.layers where user_id = 'fb-owner'),
  0,
  'replace_workspace accepts an empty workspace'
);
select is(
  (select count(*)::int from public.map_objects where user_id = 'fb-owner'),
  0,
  'an empty replacement leaves no objects'
);

select * from finish();

rollback;
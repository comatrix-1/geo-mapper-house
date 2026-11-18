-- Workspace persistence: layers and map objects as related rows.
--
-- Identifiers are text because they come from the existing Firestore
-- documents and from project files; preserving them exactly keeps imports and
-- saved storage references working. Owner ids are text for the same reason:
-- during the Phase 1 cutover the owner is a Firebase UID, which is not a UUID.

-- Private helpers live here: the schema is not exposed through the Data API
-- and holds no table grants for API roles.
create schema if not exists app_private;

grant usage on schema app_private to authenticated;

create table if not exists public.layers (
  id text not null,
  user_id text not null,
  name text not null,
  visible boolean not null default true,
  style jsonb not null default '{}'::jsonb,
  sort_order integer not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint layers_pkey primary key (user_id, id),
  constraint layers_id_not_blank check (length(id) > 0),
  constraint layers_user_id_not_blank check (length(user_id) > 0),
  -- Reorders swap positions inside one transaction, so uniqueness is checked
  -- at commit rather than per row.
  constraint layers_owner_order_key unique (user_id, sort_order)
    deferrable initially deferred
);

create table if not exists public.map_objects (
  id text not null,
  user_id text not null,
  layer_id text not null,
  type text not null,
  title text not null default '',
  description text not null default '',
  sort_order integer not null,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint map_objects_pkey primary key (user_id, id),
  constraint map_objects_id_not_blank check (length(id) > 0),
  constraint map_objects_type_check check (type in ('point', 'circle', 'polyline', 'polygon', 'image')),
  -- Same-owner layer membership: an object can never point at another user's
  -- layer, even if a client submits a mismatched layer id. Deferred so the
  -- owner cutover can re-key layers and objects inside one transaction.
  constraint map_objects_layer_fkey
    foreign key (user_id, layer_id) references public.layers (user_id, id)
    on delete cascade
    deferrable initially deferred,
  constraint map_objects_owner_layer_order_key unique (user_id, layer_id, sort_order)
    deferrable initially deferred
);

-- The unique constraints above already provide the two owner-scoped ordered
-- scans the app performs (layers by owner and order, objects by owner, layer
-- and order), so no additional indexes are needed.

create or replace function app_private.touch_updated_at()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists layers_touch_updated_at on public.layers;
create trigger layers_touch_updated_at
  before update on public.layers
  for each row execute function app_private.touch_updated_at();

drop trigger if exists map_objects_touch_updated_at on public.map_objects;
create trigger map_objects_touch_updated_at
  before update on public.map_objects
  for each row execute function app_private.touch_updated_at();

revoke all on public.layers from anon;
revoke all on public.map_objects from anon;
grant select, insert, update, delete on public.layers to authenticated;
grant select, insert, update, delete on public.map_objects to authenticated;

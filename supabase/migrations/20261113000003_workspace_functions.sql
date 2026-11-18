-- Ordered workspace mutations.
--
-- Ordering is stored in sort_order columns, and every operation that changes
-- order rewrites the affected positions in a single statement inside one
-- transaction. Doing this in the database keeps the optimistic client update
-- atomic: a failed call leaves both layers untouched instead of leaving gaps
-- or duplicate positions behind. All functions are security invoker, so RLS
-- still applies to the caller.

create or replace function app_private.array_insert(p_values text[], p_index integer, p_value text)
returns text[]
language sql
immutable
set search_path = ''
as $$
  -- 0-based destination index; clamped to append at the end.
  select coalesce(p_values[1:least(greatest(p_index, 0), cardinality(p_values))], array[]::text[])
      || p_value
      || coalesce(p_values[least(greatest(p_index, 0), cardinality(p_values)) + 1:cardinality(p_values)], array[]::text[])
$$;

create or replace function app_private.array_move(p_values text[], p_value text, p_index integer)
returns text[]
language sql
immutable
set search_path = ''
as $$
  select app_private.array_insert(array_remove(p_values, p_value), p_index, p_value)
$$;

/** Reorder layers so the dragged layer takes the target layer's position. */
create or replace function public.reorder_layers(p_dragged_id text, p_target_id text)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_owner text := app_private.current_owner_id();
  v_ids text[];
  v_target_index integer;
begin
  if v_owner is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if p_dragged_id = p_target_id then
    return;
  end if;

  select array_agg(id order by sort_order) into v_ids
    from public.layers
   where user_id = v_owner;

  if v_ids is null
     or not (p_dragged_id = any(v_ids))
     or not (p_target_id = any(v_ids)) then
    raise exception 'layer not found' using errcode = 'P0002';
  end if;

  -- The client computes the destination from the pre-move list; the insert
  -- helper clamps it the same way a splice would.
  v_target_index := array_position(v_ids, p_target_id) - 1;
  v_ids := app_private.array_move(v_ids, p_dragged_id, v_target_index);

  update public.layers as l
     set sort_order = ordered.position - 1
    from unnest(v_ids) with ordinality as ordered(id, position)
   where l.user_id = v_owner
     and l.id = ordered.id;
end;
$$;

/** Reorder objects inside one layer. p_target_index is 0-based. */
create or replace function public.reorder_objects(
  p_layer_id text,
  p_object_id text,
  p_target_index integer
)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_owner text := app_private.current_owner_id();
  v_ids text[];
begin
  if v_owner is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;

  if not exists (
    select 1 from public.layers where user_id = v_owner and id = p_layer_id
  ) then
    raise exception 'layer not found' using errcode = 'P0002';
  end if;

  select array_agg(id order by sort_order) into v_ids
    from public.map_objects
   where user_id = v_owner
     and layer_id = p_layer_id;

  if v_ids is null or not (p_object_id = any(v_ids)) then
    raise exception 'object not found in layer' using errcode = 'P0002';
  end if;

  v_ids := app_private.array_move(v_ids, p_object_id, p_target_index);

  update public.map_objects as o
     set sort_order = ordered.position - 1
    from unnest(v_ids) with ordinality as ordered(id, position)
   where o.user_id = v_owner
     and o.layer_id = p_layer_id
     and o.id = ordered.id;
end;
$$;

/**
 * Move an object into another layer, optionally at a 0-based index in that
 * layer. Without an index the object is appended. A move to the object's own
 * layer only reorders it.
 */
create or replace function public.move_object(
  p_object_id text,
  p_target_layer_id text,
  p_target_index integer default null
)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_owner text := app_private.current_owner_id();
  v_source_layer_id text;
  v_source_ids text[];
  v_target_ids text[];
begin
  if v_owner is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;

  select layer_id into v_source_layer_id
    from public.map_objects
   where user_id = v_owner
     and id = p_object_id;

  if v_source_layer_id is null then
    raise exception 'object not found' using errcode = 'P0002';
  end if;

  if not exists (
    select 1 from public.layers where user_id = v_owner and id = p_target_layer_id
  ) then
    raise exception 'layer not found' using errcode = 'P0002';
  end if;

  if v_source_layer_id = p_target_layer_id then
    if p_target_index is null then
      return;
    end if;
    perform public.reorder_objects(p_target_layer_id, p_object_id, p_target_index);
    return;
  end if;

  -- Close the gap left behind in the source layer.
  select array_agg(id order by sort_order) into v_source_ids
    from public.map_objects
   where user_id = v_owner
     and layer_id = v_source_layer_id;

  v_source_ids := array_remove(v_source_ids, p_object_id);

  if cardinality(v_source_ids) > 0 then
    update public.map_objects as o
       set sort_order = ordered.position - 1
      from unnest(v_source_ids) with ordinality as ordered(id, position)
     where o.user_id = v_owner
       and o.layer_id = v_source_layer_id
       and o.id = ordered.id;
  end if;

  select array_agg(id order by sort_order) into v_target_ids
    from public.map_objects
   where user_id = v_owner
     and layer_id = p_target_layer_id;

  v_target_ids := coalesce(v_target_ids, array[]::text[]);

  -- Insert the object itself (still stored in the source layer) into the
  -- target ordering; the update below reparents it as it renumbers.
  v_target_ids := case
    when p_target_index is null then v_target_ids || p_object_id
    else app_private.array_insert(v_target_ids, p_target_index, p_object_id)
  end;

  update public.map_objects as o
     set layer_id = p_target_layer_id,
         sort_order = ordered.position - 1
    from unnest(v_target_ids) with ordinality as ordered(id, position)
   where o.user_id = v_owner
     and o.id = ordered.id;
end;
$$;

/**
 * Replace the caller's whole workspace with the supplied rows in one
 * transaction. Rows absent from the payload are deleted (objects first, then
 * layers), which is what keeps a loaded project from leaving stale records
 * behind. Invalid payloads — including an object that points at a layer the
 * caller does not own — abort and roll back the whole replacement.
 *
 * Row shapes:
 *   layers: {id, name, visible, style, sort_order}
 *   objects: {id, layer_id, type, title, description, sort_order, payload}
 */
create or replace function public.replace_workspace(p_layers jsonb, p_objects jsonb)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_owner text := app_private.current_owner_id();
begin
  if v_owner is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;

  delete from public.map_objects where user_id = v_owner;
  delete from public.layers where user_id = v_owner;

  insert into public.layers (user_id, id, name, visible, style, sort_order)
  select v_owner, r.id, r.name, coalesce(r.visible, true), coalesce(r.style, '{}'::jsonb), r.sort_order
    from jsonb_to_recordset(coalesce(p_layers, '[]'::jsonb))
      as r(id text, name text, visible boolean, style jsonb, sort_order integer);

  insert into public.map_objects (user_id, id, layer_id, type, title, description, sort_order, payload)
  select v_owner,
         r.id,
         r.layer_id,
         r.type,
         coalesce(r.title, ''),
         coalesce(r.description, ''),
         r.sort_order,
         coalesce(r.payload, '{}'::jsonb)
    from jsonb_to_recordset(coalesce(p_objects, '[]'::jsonb))
      as r(id text, layer_id text, type text, title text, description text, sort_order integer, payload jsonb);
end;
$$;

revoke all on function public.reorder_layers(text, text) from public;
revoke all on function public.reorder_objects(text, text, integer) from public;
revoke all on function public.move_object(text, text, integer) from public;
revoke all on function public.replace_workspace(jsonb, jsonb) from public;

grant execute on function public.reorder_layers(text, text) to authenticated;
grant execute on function public.reorder_objects(text, text, integer) to authenticated;
grant execute on function public.move_object(text, text, integer) to authenticated;
grant execute on function public.replace_workspace(jsonb, jsonb) to authenticated;

import type { Layer, MapObject } from '../types';
import { displayedObjectIds } from './dragDropState';
import { supabase } from './supabase';

/**
 * Backend-neutral workspace persistence.
 *
 * The app's workspace is layers and objects in display order; Postgres stores
 * them as related rows with explicit `sort_order` positions. This module owns
 * the row shape in both directions so the React layer never handles snake_case
 * rows, column names, or ordering rules. Ordering changes that must be atomic
 * go through the database functions (`reorder_layers`, `reorder_objects`,
 * `move_object`, `replace_workspace`).
 */

export interface WorkspaceSnapshot {
  layers: Layer[];
  objects: MapObject[];
}

export interface LayerRow {
  id: string;
  name: string;
  visible: boolean;
  style: Layer['style'];
  sort_order: number;
}

export interface ObjectRow {
  id: string;
  layer_id: string;
  type: MapObject['type'];
  title: string;
  description: string;
  sort_order: number;
  payload: Record<string, unknown>;
}

export interface ObjectPlacement {
  object: MapObject;
  sortOrder: number;
}

const LAYER_COLUMNS = 'id, name, visible, style, sort_order';
const OBJECT_COLUMNS = 'id, layer_id, type, title, description, sort_order, payload';

/** Variation-specific fields (geometry, rotation, images, ...) live in JSONB. */
export const toObjectRow = (object: MapObject, sortOrder: number): ObjectRow => {
  const { id, layerId, type, title, description, ...payload } = object;
  return {
    id,
    layer_id: layerId,
    type,
    title,
    description: description ?? '',
    sort_order: sortOrder,
    payload: payload as Record<string, unknown>,
  };
};

export const toLayerRow = (layer: Layer, sortOrder: number): LayerRow => ({
  id: layer.id,
  name: layer.name,
  visible: layer.visible,
  style: layer.style,
  sort_order: sortOrder,
});

export const fromLayerRow = (row: LayerRow): Layer => ({
  id: row.id,
  name: row.name,
  visible: row.visible,
  style: row.style,
});

export const fromObjectRow = (row: ObjectRow): MapObject => ({
  id: row.id,
  layerId: row.layer_id,
  type: row.type,
  title: row.title,
  description: row.description,
  ...(row.payload ?? {}),
}) as MapObject;

/** Load the signed-in owner's workspace in display order. */
export async function loadWorkspace(ownerId: string): Promise<WorkspaceSnapshot> {
  const [layersResult, objectsResult] = await Promise.all([
    supabase
      .from('layers')
      .select(LAYER_COLUMNS)
      .eq('user_id', ownerId)
      .order('sort_order', { ascending: true }),
    supabase
      .from('map_objects')
      .select(OBJECT_COLUMNS)
      .eq('user_id', ownerId)
      .order('sort_order', { ascending: true }),
  ]);

  if (layersResult.error) {
    throw new Error(`Failed to load layers: ${layersResult.error.message}`);
  }
  if (objectsResult.error) {
    throw new Error(`Failed to load objects: ${objectsResult.error.message}`);
  }

  const layerRows = (layersResult.data ?? []) as LayerRow[];
  const objectRows = (objectsResult.data ?? []) as ObjectRow[];

  // Rows arrive ordered by position; grouping preserves that order per layer.
  const orderByLayer = new Map<string, string[]>();
  for (const row of objectRows) {
    const order = orderByLayer.get(row.layer_id);
    if (order) order.push(row.id);
    else orderByLayer.set(row.layer_id, [row.id]);
  }

  return {
    layers: layerRows.map((row) => ({
      ...fromLayerRow(row),
      objectOrder: orderByLayer.get(row.id) ?? [],
    })),
    objects: objectRows.map(fromObjectRow),
  };
}

/** Upsert the layer list, writing each layer's array position as its order. */
export async function saveLayers(ownerId: string, layers: Layer[]): Promise<void> {
  if (layers.length === 0) return;

  const rows = layers.map((layer, index) => ({
    user_id: ownerId,
    ...toLayerRow(layer, index),
  }));

  const { error } = await supabase
    .from('layers')
    .upsert(rows, { onConflict: 'user_id,id' });

  if (error) throw new Error(`Failed to save layers: ${error.message}`);
}

/** Delete a layer; its objects are removed by the ON DELETE CASCADE key. */
export async function deleteLayer(ownerId: string, layerId: string): Promise<void> {
  const { error } = await supabase
    .from('layers')
    .delete()
    .eq('user_id', ownerId)
    .eq('id', layerId);

  if (error) throw new Error(`Failed to delete layer: ${error.message}`);
}

/** Insert or update one object at an explicit position in its layer. */
export async function saveObject(
  ownerId: string,
  object: MapObject,
  sortOrder: number,
): Promise<void> {
  const { error } = await supabase
    .from('map_objects')
    .upsert(
      { user_id: ownerId, ...toObjectRow(object, sortOrder) },
      { onConflict: 'user_id,id' },
    );

  if (error) throw new Error(`Failed to save object: ${error.message}`);
}

/** Insert or update several objects (imports) in one statement. */
export async function saveObjects(
  ownerId: string,
  placements: ObjectPlacement[],
): Promise<void> {
  if (placements.length === 0) return;

  const rows = placements.map(({ object, sortOrder }) => ({
    user_id: ownerId,
    ...toObjectRow(object, sortOrder),
  }));

  const { error } = await supabase
    .from('map_objects')
    .upsert(rows, { onConflict: 'user_id,id' });

  if (error) throw new Error(`Failed to save objects: ${error.message}`);
}

export async function deleteObject(ownerId: string, objectId: string): Promise<void> {
  const { error } = await supabase
    .from('map_objects')
    .delete()
    .eq('user_id', ownerId)
    .eq('id', objectId);

  if (error) throw new Error(`Failed to delete object: ${error.message}`);
}

/** Atomically move a layer to the target layer's position. */
export async function reorderLayers(draggedId: string, targetId: string): Promise<void> {
  const { error } = await supabase.rpc('reorder_layers', {
    p_dragged_id: draggedId,
    p_target_id: targetId,
  });

  if (error) throw new Error(`Failed to reorder layers: ${error.message}`);
}

/** Atomically move an object to an index in its own layer. */
export async function reorderObjects(
  layerId: string,
  objectId: string,
  targetIndex: number,
): Promise<void> {
  const { error } = await supabase.rpc('reorder_objects', {
    p_layer_id: layerId,
    p_object_id: objectId,
    p_target_index: targetIndex,
  });

  if (error) throw new Error(`Failed to reorder objects: ${error.message}`);
}

/** Atomically reparent an object, optionally at an index in the new layer. */
export async function moveObject(
  objectId: string,
  targetLayerId: string,
  targetIndex?: number,
): Promise<void> {
  const { error } = await supabase.rpc('move_object', {
    p_object_id: objectId,
    p_target_layer_id: targetLayerId,
    p_target_index: targetIndex ?? null,
  });

  if (error) throw new Error(`Failed to move object: ${error.message}`);
}

/**
 * Replace the whole workspace in one transaction so records omitted from the
 * replacement cannot survive in the database.
 */
export async function replaceWorkspace(
  layers: Layer[],
  objects: MapObject[],
): Promise<void> {
  const layerRows = layers.map((layer, index) => toLayerRow(layer, index));
  const objectRows: ObjectRow[] = [];
  const placed = new Set<string>();

  for (const layer of layers) {
    displayedObjectIds(layer, objects).forEach((id, index) => {
      const object = objects.find((o) => o.id === id);
      if (!object) return;
      objectRows.push(toObjectRow(object, index));
      placed.add(id);
    });
  }

  const skipped = objects.filter((o) => !placed.has(o.id));
  if (skipped.length > 0) {
    // Malformed project files can reference a missing layer; those objects
    // have nowhere to live and would abort the whole replacement.
    console.warn(
      `Skipping ${skipped.length} object(s) without a known layer during replacement.`,
    );
  }

  const { error } = await supabase.rpc('replace_workspace', {
    p_layers: layerRows,
    p_objects: objectRows,
  });

  if (error) throw new Error(`Failed to replace workspace: ${error.message}`);
}

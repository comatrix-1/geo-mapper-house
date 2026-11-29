import { useEffect, useState } from 'react';
import type { Layer, MapObject } from '../types';
import {
  deleteLayer as deleteLayerRow,
  deleteObject as deleteObjectRow,
  loadWorkspace,
  moveObject as moveObjectRow,
  replaceWorkspace,
  reorderLayers as reorderLayersRows,
  reorderObjects as reorderObjectsRows,
  saveLayers,
  saveObject,
  saveObjects,
} from '../utils/workspaceStore';
import {
  assignFreshIds,
  createLayer,
  deleteLayerCascade,
  repairActiveLayerId
} from '../utils/workspaceState';
import {
  applyDragCommand,
  displayedObjectIds,
  toDragCommand,
  type DragCommand,
} from '../utils/dragDropState';

// The workspace starts empty — layers are created by the user from the sidebar.
const DEFAULT_LAYERS: Layer[] = [];

/** Display index of an object inside its layer, or 0 when it is not placed. */
function sortOrderOf(layers: Layer[], objects: MapObject[], object: MapObject): number {
  const layer = layers.find((l) => l.id === object.layerId);
  if (!layer) return 0;
  const index = displayedObjectIds(layer, objects).indexOf(object.id);
  return index === -1 ? 0 : index;
}

/**
 * Facade over the persisted workspace (layers, objects, active layer).
 *
 * Responsibilities:
 * - Load from Supabase Postgres on sign-in; reset to the empty workspace on
 *   sign-out.
 * - Keep the active layer invariant (it must always reference an existing
 *   layer, '' when none do).
 * - Persist every mutation for signed-in users.
 *
 * Actions are intent-based so components never manipulate raw state, with one
 * exception: setObjects is exposed because MapBoard performs its own optimistic
 * updates through the React setter contract it was built against.
 *
 * `onPersistenceError` receives the user-facing message for a failed write; the
 * caller owns how it is displayed, so the hook stays free of UI concerns.
 */
export function useWorkspace(
  ownerId: string | null,
  onPersistenceError?: (message: string) => void,
) {
  const [layers, setLayers] = useState<Layer[]>(DEFAULT_LAYERS);
  const [objects, setObjects] = useState<MapObject[]>([]);
  const [activeLayerId, setActiveLayerId] = useState<string>('');

  // Load when a session appears; setState runs in the load callback, not in
  // the effect body. The cancelled flag keeps a slow load from repopulating
  // state after the user has already signed out.
  useEffect(() => {
    if (!ownerId) return;

    let cancelled = false;
    loadWorkspace(ownerId)
      .then((data) => {
        if (cancelled) return;
        // No stored layers: keep the empty default, there is nothing to persist.
        setLayers(data.layers.length > 0 ? data.layers : DEFAULT_LAYERS);
        setObjects(data.objects);
      })
      .catch((err) => {
        console.error('Failed to load user data:', err);
        onPersistenceError?.('Could not load your workspace.');
      });
    return () => {
      cancelled = true;
    };
  }, [ownerId, onPersistenceError]);

  // Sign-out reset: render-phase state adjustment (the React-endorsed
  // alternative to a setState-in-effect reset) — when the session id changes,
  // clear back to the empty workspace so nothing renders against stale data.
  const [prevOwnerId, setPrevOwnerId] = useState(ownerId);
  if (prevOwnerId !== ownerId) {
    setPrevOwnerId(ownerId);
    if (!ownerId) {
      setLayers(DEFAULT_LAYERS);
      setObjects([]);
      setActiveLayerId('');
    }
  }

  // Data integrity: ensure the active layer always exists locally.
  // Render-phase state adjustment (the React-endorsed alternative to a
  // setState-in-effect reset): compare against a snapshot of the previous
  // values and repair state only when they actually changed. With zero layers
  // there is nothing to select, so the id is cleared rather than left dangling —
  // otherwise every object drawn afterwards would be assigned to a layer that
  // does not exist.
  const [prevLayerState, setPrevLayerState] = useState({ layers, activeLayerId });
  if (prevLayerState.layers !== layers || prevLayerState.activeLayerId !== activeLayerId) {
    setPrevLayerState({ layers, activeLayerId });
    const repaired = repairActiveLayerId(layers, activeLayerId);
    if (repaired !== activeLayerId) {
      setActiveLayerId(repaired);
    }
  }

  // Persistence is fire-and-forget by design (optimistic UI); failures are
  // logged and surfaced instead of left as unhandled promise rejections.
  const persist = (operation: () => Promise<unknown>) => {
    operation().catch((err) => {
      console.error('Workspace persistence failed:', err);
      onPersistenceError?.('Could not save changes.');
    });
  };

  /** Replace the layer list and persist it (array positions become the order). */
  const commitLayers = (transform: (current: Layer[]) => Layer[]) => {
    const nextLayers = transform(layers);
    setLayers(nextLayers);
    if (ownerId) persist(() => saveLayers(ownerId, nextLayers));
  };

  const addLayer = () => {
    const newLayer = createLayer(layers.length);
    commitLayers((current) => [...current, newLayer]);
    setActiveLayerId(newLayer.id);
  };

  const deleteLayer = (layerId: string) => {
    if (layers.length === 0) return;

    const next = deleteLayerCascade({ layers, objects, activeLayerId }, layerId);
    setLayers(next.layers);
    setObjects(next.objects);
    setActiveLayerId(next.activeLayerId);

    // The database removes the layer's objects through ON DELETE CASCADE.
    if (ownerId) persist(() => deleteLayerRow(ownerId, layerId));
  };

  const toggleLayerVisibility = (layerId: string) => {
    commitLayers((current) =>
      current.map((l) => (l.id === layerId ? { ...l, visible: !l.visible } : l))
    );
  };

  const updateLayer = (updatedLayer: Layer) => {
    commitLayers((current) =>
      current.map((l) => (l.id === updatedLayer.id ? updatedLayer : l))
    );
  };

  /** Applies a decoded drag command to workspace state in one step and
   * persists it through the matching database function, which rewrites every
   * affected position atomically. No-op commands short-circuit before any
   * state update or request, which is what keeps a wasted drop onto the
   * object's own position free. */
  const dispatchDragCommand = (command: DragCommand) => {
    const result = applyDragCommand({ layers, objects }, command);
    const untouched =
      result.layers === layers &&
      result.objects === objects &&
      result.changedLayers.length === 0 &&
      result.movedObject === null;
    if (untouched) return;

    setLayers(result.layers);
    setObjects(result.objects);

    if (!ownerId) return;

    switch (command.type) {
      case 'reorder':
        persist(() => reorderLayersRows(command.draggedLayerId, command.targetLayerId));
        break;
      case 'reorderObject': {
        const reordered = result.objects.find((o) => o.id === command.objectId);
        if (reordered) {
          persist(() =>
            reorderObjectsRows(reordered.layerId, command.objectId, command.targetIndex)
          );
        }
        break;
      }
      case 'moveObject':
        persist(() => moveObjectRow(command.objectId, command.targetLayerId));
        break;
      case 'moveObjectAtIndex':
        persist(() =>
          moveObjectRow(command.objectId, command.targetLayerId, command.targetIndex)
        );
        break;
      default:
        break;
    }
  };

  /** Reorder layers after a drag-and-drop drop; persists the new order. */
  const reorderLayer = (draggedId: string, targetId: string) => {
    dispatchDragCommand(
      toDragCommand(`layer:${draggedId}`, `layer:${targetId}`)
    );
  };

  /** Move an object to another layer after a drag-and-drop drop, optionally
   * at an explicit position in the target layer's display order. A drop back
   * onto the object's own layer is suppressed entirely: no state update and
   * no persistence request. */
  const moveObjectToLayerAt = (objectId: string, targetLayerId: string, targetIndex?: number) => {
    dispatchDragCommand(
      targetIndex === undefined
        ? toDragCommand(`object:${objectId}`, `layer:${targetLayerId}`)
        : { type: 'moveObjectAtIndex', objectId, targetLayerId, targetIndex }
    );
  };

  /** Re-sort an object within its own layer, persisting the layer's order. */
  const reorderObjectInLayerAt = (objectId: string, targetIndex: number) => {
    dispatchDragCommand({ type: 'reorderObject', objectId, targetIndex });
  };

  /** Persist an object the map has already applied optimistically (create or update). */
  const persistObject = (obj: MapObject) => {
    if (!ownerId) return;

    const existing = objects.find((o) => o.id === obj.id);
    const sortOrder = existing
      ? sortOrderOf(layers, objects, existing)
      // A new object is appended to the end of its layer.
      : objects.filter((o) => o.layerId === obj.layerId).length;

    persist(() => saveObject(ownerId, obj, sortOrder));
  };

  /**
   * Insert a new object and resolve only once it is persisted. Used by flows
   * that must undo external side effects (an uploaded file) when the save
   * fails.
   */
  const createObject = async (obj: MapObject) => {
    if (!ownerId) throw new Error('Sign in is required to save objects.');
    const sortOrder = objects.filter((o) => o.layerId === obj.layerId).length;
    await saveObject(ownerId, obj, sortOrder);
    setObjects((prev) => [...prev, obj]);
  };

  /**
   * Delete one object and resolve only once the row is gone. Used by flows
   * that keep a Storage file until the record is removed.
   */
  const removeObject = async (id: string) => {
    // Signed-out workspaces have nothing persisted; drop the object locally.
    if (ownerId) await deleteObjectRow(ownerId, id);
    setObjects((prev) => prev.filter((o) => o.id !== id));
  };

  /** Patch an object from the details panel: optimistic local update + persistence. */
  const patchObject = (id: string, updates: Partial<MapObject>) => {
    setObjects((prev) => prev.map((o) => (o.id === id ? { ...o, ...updates } as MapObject : o)));
    const target = objects.find((o) => o.id === id);
    if (target && ownerId) {
      const updated = { ...target, ...updates } as MapObject;
      persist(() => saveObject(ownerId, updated, sortOrderOf(layers, objects, target)));
    }
  };

  /** Merge imported data after regenerating ids to prevent collisions. */
  const importData = (newLayers: Layer[], newObjects: MapObject[]) => {
    const { layers: remappedLayers, objects: remappedObjects } = assignFreshIds(newLayers, newObjects);
    const finalLayers = [...layers, ...remappedLayers];
    const finalObjects = [...objects, ...remappedObjects];

    setLayers(finalLayers);
    setObjects(finalObjects);

    if (ownerId) {
      // Imported objects append after whatever their layer already holds.
      const nextPosition = new Map<string, number>();
      objects.forEach((o) => {
        nextPosition.set(o.layerId, (nextPosition.get(o.layerId) ?? 0) + 1);
      });
      const placements = remappedObjects.map((object) => {
        const sortOrder = nextPosition.get(object.layerId) ?? 0;
        nextPosition.set(object.layerId, sortOrder + 1);
        return { object, sortOrder };
      });

      persist(() => saveLayers(ownerId, finalLayers));
      persist(() => saveObjects(ownerId, placements));
    }

    // Set active layer to the first imported one
    if (remappedLayers.length > 0) {
      setActiveLayerId(remappedLayers[0].id);
    }
  };

  /**
   * Replace the whole workspace (project-file load) through one transactional
   * database call, so records omitted from the loaded project are deleted.
   */
  const replaceAll = (loadedLayers: Layer[], loadedObjects: MapObject[]) => {
    setLayers(loadedLayers);
    setObjects(loadedObjects);
    if (loadedLayers.length > 0) {
      setActiveLayerId(loadedLayers[0].id);
    }
    if (ownerId) persist(() => replaceWorkspace(loadedLayers, loadedObjects));
  };

  return {
    layers,
    objects,
    activeLayerId,
    setActiveLayerId,
    setObjects,
    addLayer,
    deleteLayer,
    toggleLayerVisibility,
    updateLayer,
    reorderLayer,
    moveObjectToLayerAt,
    reorderObjectInLayerAt,
    persistObject,
    createObject,
    removeObject,
    patchObject,
    importData,
    replaceAll
  };
}

export type Workspace = ReturnType<typeof useWorkspace>;

import { renderHook, act, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const store = vi.hoisted(() => ({
  loadWorkspace: vi.fn(),
  saveLayers: vi.fn(),
  deleteLayer: vi.fn(),
  saveObject: vi.fn(),
  saveObjects: vi.fn(),
  deleteObject: vi.fn(),
  reorderLayers: vi.fn(),
  reorderObjects: vi.fn(),
  moveObject: vi.fn(),
  replaceWorkspace: vi.fn(),
}));

vi.mock('../../src/utils/workspaceStore', () => store);

import { useWorkspace } from '../../src/hooks/use-workspace';
import type { Layer, MapObject, MapPoint } from '../../src/types';

const style = { borderColor: '#000', borderWidth: 1, fillColor: '#fff', fillOpacity: 0.1 };
const layerA: Layer = { id: 'l1', name: 'A', visible: true, style };
const layerB: Layer = { id: 'l2', name: 'B', visible: true, style };

const point = (id: string, layerId: string): MapPoint => ({
  id,
  layerId,
  type: 'point',
  title: id,
  description: '',
  position: { lat: 1, lng: 2 },
});

function renderWorkspace(ownerId: string | null, onError = vi.fn()) {
  return renderHook(
    ({ owner }: { owner: string | null }) => useWorkspace(owner, onError),
    { initialProps: { owner: ownerId } },
  );
}

/** Render signed in with a pre-seeded saved workspace. */
async function renderWithWorkspace(
  layers: Layer[] = [layerA, layerB],
  objects: MapObject[] = [point('p1', 'l1'), point('p2', 'l2')],
) {
  store.loadWorkspace.mockResolvedValue({ layers, objects });
  const rendered = renderWorkspace('u1');
  await waitFor(() => expect(rendered.result.current.layers).toHaveLength(layers.length));
  return rendered;
}

beforeEach(() => {
  vi.clearAllMocks();
  store.loadWorkspace.mockResolvedValue({ layers: [], objects: [] });
  store.saveLayers.mockResolvedValue(undefined);
  store.deleteLayer.mockResolvedValue(undefined);
  store.saveObject.mockResolvedValue(undefined);
  store.saveObjects.mockResolvedValue(undefined);
  store.deleteObject.mockResolvedValue(undefined);
  store.reorderLayers.mockResolvedValue(undefined);
  store.reorderObjects.mockResolvedValue(undefined);
  store.moveObject.mockResolvedValue(undefined);
  store.replaceWorkspace.mockResolvedValue(undefined);
});

describe('workspace loading', () => {
  it('restores the owner rows and selects the first layer', async () => {
    const { result } = await renderWithWorkspace();

    expect(store.loadWorkspace).toHaveBeenCalledWith('u1');
    expect(result.current.objects.map((o) => o.id)).toEqual(['p1', 'p2']);
    expect(result.current.activeLayerId).toBe('l1');
  });

  it('keeps the empty workspace when the owner has no saved rows', async () => {
    const { result } = renderWorkspace('u1');

    await waitFor(() => expect(store.loadWorkspace).toHaveBeenCalledWith('u1'));
    expect(result.current.layers).toEqual([]);
    expect(result.current.objects).toEqual([]);
    expect(result.current.activeLayerId).toBe('');
  });

  it('does not load while signed out', () => {
    renderWorkspace(null);
    expect(store.loadWorkspace).not.toHaveBeenCalled();
  });

  it('reports a failed load through the caller', async () => {
    const onError = vi.fn();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    store.loadWorkspace.mockRejectedValue(new Error('network down'));

    renderWorkspace('u1', onError);

    await waitFor(() => expect(onError).toHaveBeenCalledWith('Could not load your workspace.'));
    vi.mocked(console.error).mockRestore();
  });
});

describe('saving changes', () => {
  it('appends a created object and awaits its row write', async () => {
    const { result } = await renderWithWorkspace();
    const created = point('p3', 'l1');

    await act(() => result.current.createObject(created));

    expect(store.saveObject).toHaveBeenCalledWith('u1', created, 1);
    expect(result.current.objects.map((o) => o.id)).toEqual(['p1', 'p2', 'p3']);
  });

  it('refuses to create an object while signed out', async () => {
    const { result } = renderWorkspace(null);

    await expect(result.current.createObject(point('p3', 'l1'))).rejects.toThrow(
      'Sign in is required',
    );
    expect(store.saveObject).not.toHaveBeenCalled();
  });

  it('awaits the row delete before removing the object locally', async () => {
    const { result } = await renderWithWorkspace();

    await act(() => result.current.removeObject('p1'));

    expect(store.deleteObject).toHaveBeenCalledWith('u1', 'p1');
    expect(result.current.objects.map((o) => o.id)).toEqual(['p2']);
  });

  it('removes a signed-out object locally without a row delete', async () => {
    const { result } = renderWorkspace(null);

    await act(() => result.current.removeObject('p1'));

    expect(store.deleteObject).not.toHaveBeenCalled();
    expect(result.current.objects).toEqual([]);
  });

  it('deletes a layer, its local objects, and the persisted row', async () => {
    const { result } = await renderWithWorkspace();

    await act(() => result.current.deleteLayer('l1'));

    expect(store.deleteLayer).toHaveBeenCalledWith('u1', 'l1');
    expect(result.current.layers.map((l) => l.id)).toEqual(['l2']);
    expect(result.current.objects.map((o) => o.id)).toEqual(['p2']);
    expect(result.current.activeLayerId).toBe('l2');
  });

  it('persists an edited object at its current position', async () => {
    const { result } = await renderWithWorkspace([layerA], [point('p1', 'l1'), point('p2', 'l1')]);

    await act(() => result.current.patchObject('p2', { title: 'Renamed' }));

    expect(result.current.objects.find((o) => o.id === 'p2')?.title).toBe('Renamed');
    expect(store.saveObject).toHaveBeenCalledWith(
      'u1',
      expect.objectContaining({ id: 'p2', title: 'Renamed' }),
      1,
    );
  });

  it('surfaces a failed write to the caller', async () => {
    const onError = vi.fn();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    store.saveObject.mockRejectedValue(new Error('rls denied'));
    store.loadWorkspace.mockResolvedValue({ layers: [layerA], objects: [] });
    const { result } = renderWorkspace('u1', onError);
    await waitFor(() => expect(result.current.layers).toHaveLength(1));

    act(() => result.current.persistObject(point('p9', 'l1')));

    await waitFor(() => expect(onError).toHaveBeenCalledWith('Could not save changes.'));
    vi.mocked(console.error).mockRestore();
  });
});

describe('ordering', () => {
  it('persists a layer reorder through one atomic call', async () => {
    const { result } = await renderWithWorkspace();

    await act(() => result.current.reorderLayer('l2', 'l1'));

    expect(store.reorderLayers).toHaveBeenCalledWith('l2', 'l1');
    expect(result.current.layers.map((l) => l.id)).toEqual(['l2', 'l1']);
  });

  it('persists an object reorder within its layer', async () => {
    const { result } = await renderWithWorkspace([layerA], [point('p1', 'l1'), point('p2', 'l1')]);

    await act(() => result.current.reorderObjectInLayerAt('p2', 0));

    expect(store.reorderObjects).toHaveBeenCalledWith('l1', 'p2', 0);
  });

  it('moves an object to another layer at an explicit index', async () => {
    const { result } = await renderWithWorkspace();

    await act(() => result.current.moveObjectToLayerAt('p1', 'l2', 1));

    expect(store.moveObject).toHaveBeenCalledWith('p1', 'l2', 1);
    expect(result.current.objects.find((o) => o.id === 'p1')?.layerId).toBe('l2');
  });

  it('does not persist a drop onto the object’s own position', async () => {
    const { result } = await renderWithWorkspace();

    await act(() => result.current.moveObjectToLayerAt('p1', 'l1'));

    expect(store.moveObject).not.toHaveBeenCalled();
  });

  it('replaces the whole workspace through the transactional function', async () => {
    const { result } = await renderWithWorkspace();
    const loadedLayers = [{ ...layerA, id: 'new-layer' }];
    const loadedObjects = [point('new-point', 'new-layer')];

    await act(() => result.current.replaceAll(loadedLayers, loadedObjects));

    expect(store.replaceWorkspace).toHaveBeenCalledWith(loadedLayers, loadedObjects);
    expect(result.current.layers).toEqual(loadedLayers);
    expect(result.current.activeLayerId).toBe('new-layer');
  });
});

describe('imports', () => {
  it('regenerates ids and appends imported rows after existing ones', async () => {
    const { result } = await renderWithWorkspace([layerA], [point('p1', 'l1')]);

    await act(() =>
      result.current.importData(
        [{ ...layerB, id: 'import-layer' }],
        [point('import-object', 'import-layer')],
      ),
    );

    expect(result.current.layers).toHaveLength(2);
    expect(result.current.layers[1].id).not.toBe('import-layer');
    const importedLayerId = result.current.layers[1].id;
    expect(result.current.objects).toHaveLength(2);
    expect(result.current.objects[1]).toMatchObject({
      layerId: importedLayerId,
      type: 'point',
    });
    expect(store.saveObjects).toHaveBeenCalledWith('u1', [
      { object: expect.objectContaining({ layerId: importedLayerId }), sortOrder: 0 },
    ]);
    expect(store.saveLayers).toHaveBeenCalledWith(
      'u1',
      expect.arrayContaining([expect.objectContaining({ id: importedLayerId })]),
    );
  });
});

describe('sign-out', () => {
  it('clears the workspace when the session disappears', async () => {
    const { result, rerender } = await renderWithWorkspace();
    expect(result.current.objects).toHaveLength(2);

    rerender({ owner: null });

    expect(result.current.layers).toEqual([]);
    expect(result.current.objects).toEqual([]);
    expect(result.current.activeLayerId).toBe('');
  });
});

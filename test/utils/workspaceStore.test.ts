import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Chainable Supabase query-builder stand-in. Every builder method records the
 * call and returns the builder; awaiting the builder resolves the per-table
 * result the test configured.
 */
const supabaseMock = vi.hoisted(() => {
  type Result = { data: unknown; error: { message: string } | null };
  const results = new Map<string, Result>();
  const calls: Array<{ table: string; method: string; args: unknown[] }> = [];

  const rpc = vi.fn(async (name: string, params: unknown) => {
    calls.push({ table: 'rpc', method: name, args: [params] });
    return { data: null, error: null };
  });

  const from = vi.fn((table: string) => {
    const builder: Record<string, unknown> = {};
    for (const method of ['select', 'eq', 'order', 'delete', 'upsert']) {
      builder[method] = (...args: unknown[]) => {
        calls.push({ table, method, args });
        return builder;
      };
    }
    builder.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
      Promise.resolve(results.get(table) ?? { data: [], error: null }).then(resolve, reject);
    return builder;
  });

  const reset = () => {
    results.clear();
    calls.length = 0;
    rpc.mockClear();
    from.mockClear();
  };

  return { results, calls, rpc, from, reset };
});

vi.mock('../../src/utils/supabase', () => ({
  supabase: { from: supabaseMock.from, rpc: supabaseMock.rpc },
  MAP_IMAGES_BUCKET: 'map-images',
}));

import {
  deleteLayer,
  deleteObject,
  fromLayerRow,
  fromObjectRow,
  loadWorkspace,
  moveObject,
  replaceWorkspace,
  reorderLayers,
  reorderObjects,
  saveLayers,
  saveObject,
  saveObjects,
  toLayerRow,
  toObjectRow,
} from '../../src/utils/workspaceStore';
import type { Layer, MapImage, MapPoint } from '../../src/types';

const layer = (id: string, overrides: Partial<Layer> = {}): Layer => ({
  id,
  name: `Layer ${id}`,
  visible: true,
  style: { borderColor: '#000', borderWidth: 1, fillColor: '#fff', fillOpacity: 0.1 },
  ...overrides,
});

const point: MapPoint = {
  id: 'p1',
  layerId: 'l1',
  type: 'point',
  title: 'Pin',
  description: 'desc',
  position: { lat: 1, lng: 2 },
};

const image: MapImage = {
  id: 'img-1',
  layerId: 'l1',
  type: 'image',
  title: 'Photo',
  description: '',
  imageUrl: 'https://example.com/photo.png',
  storagePath: 'users/u1/mapImages/img-1/photo.png',
  storageOwnerId: 'u1',
  fileName: 'photo.png',
  contentType: 'image/png',
  bounds: { southWest: { lat: 1, lng: 2 }, northEast: { lat: 3, lng: 4 } },
  rotation: 30,
  opacity: 0.4,
};

beforeEach(() => {
  supabaseMock.reset();
});

describe('row mapping', () => {
  it('keeps variation-specific fields in the JSONB payload', () => {
    const row = toObjectRow(image, 3);

    expect(row).toMatchObject({ id: 'img-1', layer_id: 'l1', type: 'image', sort_order: 3 });
    expect(row.payload).toMatchObject({
      imageUrl: image.imageUrl,
      bounds: image.bounds,
      rotation: 30,
      opacity: 0.4,
    });
    expect(row.payload).not.toHaveProperty('id');
    expect(row.payload).not.toHaveProperty('layerId');
    expect(row.payload).not.toHaveProperty('title');
    expect(row.payload).not.toHaveProperty('description');
  });

  it('round-trips an object through its row', () => {
    expect(fromObjectRow(toObjectRow(image, 0))).toEqual(image);
    expect(fromObjectRow(toObjectRow(point, 0))).toEqual(point);
  });

  it('maps layers without leaking the sort position into the app model', () => {
    const input = layer('l1');
    const row = toLayerRow(input, 2);

    expect(row.sort_order).toBe(2);
    expect(fromLayerRow(row)).toEqual(input);
  });

  it('tolerates a legacy object without optional payload fields', () => {
    const { rotation: _rotation, opacity: _opacity, ...legacy } = image;
    const restored = fromObjectRow(toObjectRow(legacy as MapImage, 0));

    expect(restored).not.toHaveProperty('rotation');
    expect(restored).not.toHaveProperty('opacity');
  });
});

describe('loadWorkspace', () => {
  it('restores layers and objects in saved order with per-layer object order', async () => {
    supabaseMock.results.set('layers', {
      data: [
        { id: 'l2', name: 'B', visible: false, style: layer('l2').style, sort_order: 1 },
        { id: 'l1', name: 'A', visible: true, style: layer('l1').style, sort_order: 0 },
      ],
      error: null,
    });
    supabaseMock.results.set('map_objects', {
      data: [
        toObjectRow({ ...point, id: 'p2', layerId: 'l1' }, 0),
        toObjectRow(point, 1),
        toObjectRow({ ...point, id: 'p3', layerId: 'l2' }, 0),
      ],
      error: null,
    });

    const snapshot = await loadWorkspace('u1');

    expect(snapshot.layers.map((l) => l.id)).toEqual(['l2', 'l1']);
    expect(snapshot.layers.find((l) => l.id === 'l1')?.objectOrder).toEqual(['p2', 'p1']);
    expect(snapshot.layers.find((l) => l.id === 'l2')?.objectOrder).toEqual(['p3']);
    expect(snapshot.objects.map((o) => o.id)).toEqual(['p2', 'p1', 'p3']);
    expect(supabaseMock.calls).toContainEqual({
      table: 'layers',
      method: 'eq',
      args: ['user_id', 'u1'],
    });
    expect(supabaseMock.calls).toContainEqual({
      table: 'map_objects',
      method: 'order',
      args: ['sort_order', { ascending: true }],
    });
  });

  it('returns an empty workspace when the owner has no rows', async () => {
    supabaseMock.results.set('layers', { data: [], error: null });
    supabaseMock.results.set('map_objects', { data: [], error: null });

    await expect(loadWorkspace('u1')).resolves.toEqual({ layers: [], objects: [] });
  });

  it('surfaces a denied read instead of reporting an empty workspace', async () => {
    supabaseMock.results.set('layers', { data: null, error: { message: 'permission denied' } });
    supabaseMock.results.set('map_objects', { data: [], error: null });

    await expect(loadWorkspace('u1')).rejects.toThrow(
      'Failed to load layers: permission denied',
    );
  });
});

describe('workspace writes', () => {
  it('writes layer positions as their array order', async () => {
    await saveLayers('u1', [layer('l2'), layer('l1')]);

    expect(supabaseMock.calls).toContainEqual({
      table: 'layers',
      method: 'upsert',
      args: [
        [
          expect.objectContaining({ user_id: 'u1', id: 'l2', sort_order: 0 }),
          expect.objectContaining({ user_id: 'u1', id: 'l1', sort_order: 1 }),
        ],
        { onConflict: 'user_id,id' },
      ],
    });
  });

  it('does not issue a request for an empty layer list', async () => {
    await saveLayers('u1', []);
    expect(supabaseMock.from).not.toHaveBeenCalled();
  });

  it('upserts a single object with its owner and position', async () => {
    await saveObject('u1', point, 4);

    expect(supabaseMock.calls).toContainEqual({
      table: 'map_objects',
      method: 'upsert',
      args: [
        expect.objectContaining({ user_id: 'u1', id: 'p1', sort_order: 4 }),
        { onConflict: 'user_id,id' },
      ],
    });
  });

  it('batch-writes imported placements', async () => {
    await saveObjects('u1', [
      { object: point, sortOrder: 0 },
      { object: { ...point, id: 'p2' }, sortOrder: 1 },
    ]);

    const upsert = supabaseMock.calls.find(
      (call) => call.table === 'map_objects' && call.method === 'upsert',
    );
    const rows = (upsert?.args[0] as Array<Record<string, unknown>>) ?? [];
    expect(rows.map((row) => [row.id, row.sort_order])).toEqual([
      ['p1', 0],
      ['p2', 1],
    ]);
  });

  it('deletes only the owner-scoped row', async () => {
    await deleteObject('u1', 'p1');
    expect(supabaseMock.calls).toContainEqual({
      table: 'map_objects',
      method: 'eq',
      args: ['user_id', 'u1'],
    });
    expect(supabaseMock.calls).toContainEqual({
      table: 'map_objects',
      method: 'eq',
      args: ['id', 'p1'],
    });
  });

  it('deletes a layer and lets the cascade key remove its objects', async () => {
    await deleteLayer('u1', 'l1');

    expect(supabaseMock.calls).toContainEqual({
      table: 'layers',
      method: 'delete',
      args: [],
    });
    expect(supabaseMock.calls).toContainEqual({
      table: 'layers',
      method: 'eq',
      args: ['id', 'l1'],
    });
  });

  it('surfaces write failures with context', async () => {
    supabaseMock.results.set('map_objects', { data: null, error: { message: 'rls denied' } });

    await expect(saveObject('u1', point, 0)).rejects.toThrow('Failed to save object: rls denied');
  });
});

describe('ordering and replacement functions', () => {
  it('reorders layers through the database function', async () => {
    await reorderLayers('l1', 'l2');

    expect(supabaseMock.rpc).toHaveBeenCalledWith('reorder_layers', {
      p_dragged_id: 'l1',
      p_target_id: 'l2',
    });
  });

  it('reorders an object at an index within its layer', async () => {
    await reorderObjects('l1', 'p1', 2);

    expect(supabaseMock.rpc).toHaveBeenCalledWith('reorder_objects', {
      p_layer_id: 'l1',
      p_object_id: 'p1',
      p_target_index: 2,
    });
  });

  it('moves an object across layers with an optional index', async () => {
    await moveObject('p1', 'l2');
    await moveObject('p1', 'l2', 1);

    expect(supabaseMock.rpc).toHaveBeenNthCalledWith(1, 'move_object', {
      p_object_id: 'p1',
      p_target_layer_id: 'l2',
      p_target_index: null,
    });
    expect(supabaseMock.rpc).toHaveBeenNthCalledWith(2, 'move_object', {
      p_object_id: 'p1',
      p_target_layer_id: 'l2',
      p_target_index: 1,
    });
  });

  it('surfaces a rejected reorder', async () => {
    supabaseMock.rpc.mockResolvedValueOnce({
      data: null,
      error: { message: 'position conflict' },
    } as never);

    await expect(reorderLayers('l1', 'l2')).rejects.toThrow(
      'Failed to reorder layers: position conflict',
    );
  });

  it('replaces the workspace with display-ordered rows', async () => {
    const layers = [
      { ...layer('l1'), objectOrder: ['p2', 'p1'] },
      layer('l2'),
    ];
    const objects = [point, { ...point, id: 'p2' }, { ...point, id: 'p3', layerId: 'l2' }];

    await replaceWorkspace(layers, objects);

    const [name, params] = supabaseMock.rpc.mock.calls[0] as [string, {
      p_layers: Array<Record<string, unknown>>;
      p_objects: Array<Record<string, unknown>>;
    }];
    expect(name).toBe('replace_workspace');
    expect(params.p_layers).toEqual([
      expect.objectContaining({ id: 'l1', sort_order: 0 }),
      expect.objectContaining({ id: 'l2', sort_order: 1 }),
    ]);
    expect(
      params.p_objects.map((row) => [row.id, row.layer_id, row.sort_order]),
    ).toEqual([
      ['p2', 'l1', 0],
      ['p1', 'l1', 1],
      ['p3', 'l2', 0],
    ]);
  });

  it('skips replacement objects whose layer is missing instead of failing the transaction', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await replaceWorkspace([layer('l1')], [point, { ...point, id: 'orphan', layerId: 'gone' }]);

    const params = supabaseMock.rpc.mock.calls[0][1] as {
      p_objects: Array<Record<string, unknown>>;
    };
    expect(params.p_objects.map((row) => row.id)).toEqual(['p1']);
    expect(warn).toHaveBeenCalledWith(
      'Skipping 1 object(s) without a known layer during replacement.',
    );
    warn.mockRestore();
  });
});

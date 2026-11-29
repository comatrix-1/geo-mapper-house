import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { orderLayerMembers, summarizeReport, transformSnapshot } from './transform.mjs';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/workspace.json', import.meta.url), 'utf8'));

test('maps layers to ordered rows, keeping ids and styles', () => {
  const { layers } = transformSnapshot(fixture);

  assert.deepEqual(layers, [
    { id: 'layer-a', name: 'Base map', visible: true, style: { opacity: 0.8 }, sort_order: 0 },
    { id: 'layer-b', name: 'Annotations', visible: false, style: {}, sort_order: 1 },
  ]);
});

test('prefers subcollection objects and reports dropped inline duplicates', () => {
  const { objects, report } = transformSnapshot(fixture);
  const duplicate = objects.find((object) => object.id === 'obj-3');

  assert.equal(duplicate.title, 'Subcollection copy');
  assert.equal(duplicate.description, 'Wins over the inline copy');
  assert.deepEqual(report.duplicates, [{ id: 'obj-3', kept: 'mapObjects', dropped: 'legacy' }]);
});

test('keeps legacy inline objects that the subcollection lacks', () => {
  const { objects } = transformSnapshot(fixture);
  const legacy = objects.find((object) => object.id === 'obj-1');

  assert.equal(legacy.layer_id, 'layer-a');
  assert.equal(legacy.type, 'circle');
  assert.deepEqual(legacy.payload, {
    center: { lat: 51.5, lng: -0.12 },
    radiusMeters: 25,
    color: '#ff0000',
  });
});

test('preserves type-specific payload fields for subcollection objects', () => {
  const { objects } = transformSnapshot(fixture);
  const point = objects.find((object) => object.id === 'obj-3');

  assert.deepEqual(point.payload, {
    position: { lat: 48.85, lng: 2.35 },
    images: ['https://example.com/pin.png'],
    rotation: 45,
  });
  assert.equal(point.sort_order, 0);
  assert.equal(point.layer_id, 'layer-a');
});

test('derives positions from the legacy objectOrder, appending omitted members', () => {
  const { objects } = transformSnapshot(fixture);

  assert.deepEqual(
    objects.map((object) => [object.id, object.layer_id, object.sort_order]),
    [
      ['obj-3', 'layer-a', 0],
      ['obj-1', 'layer-a', 1],
      ['obj-2', 'layer-b', 0],
    ],
  );
});

test('rejects objects with an unknown layer or unknown type', () => {
  const { objects, report } = transformSnapshot(fixture);

  assert.deepEqual(
    objects.map((object) => object.id).sort(),
    ['obj-1', 'obj-2', 'obj-3'],
  );
  assert.deepEqual(
    report.rejected.map((entry) => [entry.id, entry.reason]),
    [
      ['obj-orphan', 'unknown layer layer-missing'],
      ['obj-unknown-type', 'unknown type sticker'],
    ],
  );
});

test('summarizes source, destination, duplicates and rejections', () => {
  const { report } = transformSnapshot(fixture);
  report.destination = { layers: 2, objects: 3 };

  const summary = summarizeReport(report);

  assert.match(summary, /Source: 2 layer\(s\), 4 subcollection object\(s\), 2 legacy object\(s\), 5 distinct/);
  assert.match(summary, /Imported: 2 layer\(s\), 3 object\(s\)/);
  assert.match(summary, /Destination: 2 layer\(s\), 3 object\(s\)/);
  assert.match(summary, /obj-3: kept mapObjects, dropped legacy/);
  assert.match(summary, /obj-orphan: unknown layer layer-missing/);
});

test('treats an empty or missing workspace as empty', () => {
  const { layers, objects, report } = transformSnapshot({ uid: 'uid-1', user: null, mapObjects: [] });

  assert.deepEqual(layers, []);
  assert.deepEqual(objects, []);
  assert.deepEqual(report.rejected, []);
  assert.equal(report.source.distinctObjects, 0);
});

test('requires an owner uid', () => {
  assert.throws(() => transformSnapshot({ user: {}, mapObjects: [] }), /missing the owner uid/);
});

test('orders known members before omitting unknown ids', () => {
  assert.deepEqual(orderLayerMembers(['b', 'ghost', 'a', 'b'], ['a', 'b', 'c']), ['b', 'a', 'c']);
  assert.deepEqual(orderLayerMembers(undefined, ['x', 'y']), ['x', 'y']);
});

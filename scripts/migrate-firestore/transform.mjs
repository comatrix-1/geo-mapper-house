/**
 * Pure Firestore snapshot -> Postgres row transformation.
 *
 * The snapshot is the shape produced by `migrate.mjs export`:
 *   {
 *     uid: string,
 *     user: { layers?: Layer[], objects?: MapObject[] } | null,
 *     mapObjects: MapObject[]
 *   }
 *
 * No I/O here: the CLI reads the snapshot, this module decides what is valid,
 * which duplicate wins, and what each row's position is.
 */

export const OBJECT_TYPES = new Set(['point', 'circle', 'polyline', 'polygon', 'image']);

const isPlainObject = (value) =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const hasStringId = (value) => typeof value === 'string' && value.length > 0;

/**
 * Order a layer's objects: the reconciled legacy `objectOrder` list first (in
 * its own order), then any current members it omitted, in loaded order.
 */
export function orderLayerMembers(objectOrder, memberIds) {
  const members = new Set(memberIds);
  const seen = new Set();
  const ordered = [];

  if (Array.isArray(objectOrder)) {
    for (const id of objectOrder) {
      if (members.has(id) && !seen.has(id)) {
        ordered.push(id);
        seen.add(id);
      }
    }
  }

  for (const id of memberIds) {
    if (!seen.has(id)) ordered.push(id);
  }

  return ordered;
}

/** Split a Firestore object into relational columns plus a JSONB payload. */
function toObjectRow(object, sortOrder) {
  const { id, layerId, type, title, description, ...payload } = object;
  return {
    id,
    layer_id: layerId,
    type,
    title: typeof title === 'string' ? title : '',
    description: typeof description === 'string' ? description : '',
    sort_order: sortOrder,
    payload,
  };
}

/**
 * Transform a snapshot into importable rows plus a review report.
 *
 * Rules:
 * - Layers keep their array position as `sort_order`.
 * - Object ids are preserved exactly; the `mapObjects` subcollection is
 *   canonical and legacy inline objects only fill ids the subcollection lacks.
 * - Objects whose layer is missing or whose type is unknown are rejected and
 *   reported instead of imported.
 */
export function transformSnapshot(snapshot) {
  if (!isPlainObject(snapshot) || !hasStringId(snapshot.uid)) {
    throw new Error('Snapshot is missing the owner uid.');
  }

  const rejected = [];
  const duplicates = [];
  const rawLayers = Array.isArray(snapshot.user?.layers) ? snapshot.user.layers : [];
  const subObjects = Array.isArray(snapshot.mapObjects) ? snapshot.mapObjects : [];
  const legacyObjects = Array.isArray(snapshot.user?.objects) ? snapshot.user.objects : [];

  const layers = [];
  const layerIds = new Set();
  const rawLayerById = new Map();

  rawLayers.forEach((layer, index) => {
    if (!isPlainObject(layer) || !hasStringId(layer.id)) {
      rejected.push({ kind: 'layer', index, id: layer?.id ?? null, reason: 'missing string id' });
      return;
    }
    if (layerIds.has(layer.id)) {
      rejected.push({ kind: 'layer', id: layer.id, reason: 'duplicate layer id' });
      return;
    }

    layerIds.add(layer.id);
    rawLayerById.set(layer.id, layer);
    layers.push({
      id: layer.id,
      name: typeof layer.name === 'string' ? layer.name : `Layer ${index + 1}`,
      visible: layer.visible !== false,
      style: isPlainObject(layer.style) ? layer.style : {},
      sort_order: layers.length,
    });
  });

  // --- Collect distinct objects, subcollection first ----------------------

  const byId = new Map();

  subObjects.forEach((object) => {
    if (!isPlainObject(object) || !hasStringId(object.id)) {
      rejected.push({ kind: 'object', source: 'mapObjects', id: object?.id ?? null, reason: 'missing string id' });
      return;
    }
    if (byId.has(object.id)) {
      duplicates.push({ id: object.id, kept: 'mapObjects', dropped: 'mapObjects' });
      return;
    }
    byId.set(object.id, { object, source: 'mapObjects' });
  });

  legacyObjects.forEach((object) => {
    if (!isPlainObject(object) || !hasStringId(object.id)) {
      rejected.push({ kind: 'object', source: 'legacy', id: object?.id ?? null, reason: 'missing string id' });
      return;
    }
    if (byId.has(object.id)) {
      duplicates.push({ id: object.id, kept: byId.get(object.id).source, dropped: 'legacy' });
      return;
    }
    byId.set(object.id, { object, source: 'legacy' });
  });

  // --- Validate and group by layer ---------------------------------------

  const membersByLayer = new Map(layers.map((layer) => [layer.id, []]));

  for (const { object } of byId.values()) {
    if (!hasStringId(object.layerId) || !layerIds.has(object.layerId)) {
      rejected.push({
        kind: 'object',
        id: object.id,
        reason: `unknown layer ${String(object.layerId)}`,
      });
      continue;
    }
    if (!OBJECT_TYPES.has(object.type)) {
      rejected.push({ kind: 'object', id: object.id, reason: `unknown type ${String(object.type)}` });
      continue;
    }
    membersByLayer.get(object.layerId).push(object);
  }

  // --- Assign positions per layer ----------------------------------------

  const objects = [];

  for (const layer of layers) {
    const members = membersByLayer.get(layer.id);
    const memberIds = members.map((object) => object.id);
    const orderedIds = orderLayerMembers(rawLayerById.get(layer.id)?.objectOrder, memberIds);
    const memberById = new Map(members.map((object) => [object.id, object]));

    orderedIds.forEach((id, index) => {
      objects.push(toObjectRow(memberById.get(id), index));
    });
  }

  return {
    ownerId: snapshot.uid,
    layers,
    objects,
    report: {
      ownerId: snapshot.uid,
      generatedAt: new Date().toISOString(),
      source: {
        layers: rawLayers.length,
        mapObjects: subObjects.length,
        legacyObjects: legacyObjects.length,
        distinctObjects: byId.size,
      },
      imported: { layers: layers.length, objects: objects.length },
      duplicates,
      rejected,
      samples: {
        layers: layers.slice(0, 3),
        objects: objects.slice(0, 5),
      },
    },
  };
}

/** Human-readable summary for the CLI and the runbook. */
export function summarizeReport(report) {
  const lines = [
    `Owner: ${report.ownerId}`,
    `Source: ${report.source.layers} layer(s), ${report.source.mapObjects} subcollection object(s), ` +
      `${report.source.legacyObjects} legacy object(s), ${report.source.distinctObjects} distinct`,
    `Imported: ${report.imported.layers} layer(s), ${report.imported.objects} object(s)`,
  ];

  if (report.destination) {
    lines.push(
      `Destination: ${report.destination.layers} layer(s), ${report.destination.objects} object(s)`,
    );
  }

  lines.push(`Duplicates resolved: ${report.duplicates.length}`);
  for (const duplicate of report.duplicates) {
    lines.push(`  - ${duplicate.id}: kept ${duplicate.kept}, dropped ${duplicate.dropped}`);
  }

  lines.push(`Rejected records: ${report.rejected.length}`);
  for (const entry of report.rejected) {
    lines.push(`  - ${entry.kind} ${entry.id ?? `#${entry.index}`}: ${entry.reason}`);
  }

  return lines.join('\n');
}

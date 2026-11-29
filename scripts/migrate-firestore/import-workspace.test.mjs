/**
 * Integration tests for the Postgres import.
 *
 * They need a disposable database because they write rows:
 *
 *   MIGRATION_TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres \
 *     node --test import-workspace.test.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { Client } from 'pg';

import { importWorkspace } from './import-workspace.mjs';
import { transformSnapshot } from './transform.mjs';

const connectionString = process.env.MIGRATION_TEST_DATABASE_URL;
const skip = connectionString
  ? false
  : 'set MIGRATION_TEST_DATABASE_URL to a disposable Postgres/Supabase database';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/workspace.json', import.meta.url), 'utf8'));

async function countRows(ownerId) {
  const client = new Client({ connectionString });
  await client.connect();
  try {
    const result = await client.query(
      `select
         (select count(*) from public.layers where user_id = $1) as layers,
         (select count(*) from public.map_objects where user_id = $1) as objects`,
      [ownerId],
    );
    return { layers: Number(result.rows[0].layers), objects: Number(result.rows[0].objects) };
  } finally {
    await client.end();
  }
}

test('imports the fixture and repeated runs are idempotent', { skip }, async () => {
  const { ownerId, layers, objects } = transformSnapshot(fixture);

  const first = await importWorkspace({ connectionString, ownerId, layers, objects });
  const second = await importWorkspace({ connectionString, ownerId, layers, objects });

  assert.deepEqual(first, { layers: 2, objects: 3 });
  assert.deepEqual(second, first);
  assert.deepEqual(await countRows(ownerId), first);
});

test('rolls back the whole import when a row is invalid', { skip }, async () => {
  const { ownerId, layers, objects } = transformSnapshot(fixture);
  await importWorkspace({ connectionString, ownerId, layers, objects });
  const before = await countRows(ownerId);

  const broken = {
    id: 'obj-broken',
    layer_id: 'layer-missing',
    type: 'point',
    title: '',
    description: '',
    sort_order: 0,
    payload: {},
  };

  await assert.rejects(
    importWorkspace({ connectionString, ownerId, layers, objects: [...objects, broken] }),
    /violates foreign key constraint/,
  );
  assert.deepEqual(await countRows(ownerId), before);
});

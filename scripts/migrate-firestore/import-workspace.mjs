/**
 * Import transformed workspace rows into Postgres.
 *
 * The import replaces only the target owner's rows, inside one transaction, so
 * reruns from the same snapshot are deterministic and a failure leaves the
 * previous data untouched.
 */
import { Client } from 'pg';

const LAYERS_INSERT = `
  insert into public.layers (user_id, id, name, visible, style, sort_order)
  select $1, r.id, r.name, r.visible, r.style, r.sort_order
    from jsonb_to_recordset($2::jsonb)
      as r(id text, name text, visible boolean, style jsonb, sort_order integer)`;

const OBJECTS_INSERT = `
  insert into public.map_objects
    (user_id, id, layer_id, type, title, description, sort_order, payload)
  select $1, r.id, r.layer_id, r.type, r.title, r.description, r.sort_order, r.payload
    from jsonb_to_recordset($2::jsonb)
      as r(id text, layer_id text, type text, title text, description text,
           sort_order integer, payload jsonb)`;

/**
 * @param {object} options
 * @param {string} options.connectionString direct Postgres connection string
 * @param {string} options.ownerId Firebase UID that owns the rows
 * @param {Array<object>} options.layers transformed layer rows
 * @param {Array<object>} options.objects transformed object rows
 * @returns {Promise<{layers: number, objects: number}>} destination counts
 */
export async function importWorkspace({ connectionString, ownerId, layers, objects }) {
  if (!connectionString) throw new Error('A database connection string is required.');
  if (!ownerId) throw new Error('An owner id is required.');

  const client = new Client({ connectionString });
  await client.connect();

  try {
    await client.query('begin');

    // Objects first: the layer rows they reference go away with the owners.
    await client.query('delete from public.map_objects where user_id = $1', [ownerId]);
    await client.query('delete from public.layers where user_id = $1', [ownerId]);

    if (layers.length > 0) {
      await client.query(LAYERS_INSERT, [ownerId, JSON.stringify(layers)]);
    }
    if (objects.length > 0) {
      await client.query(OBJECTS_INSERT, [ownerId, JSON.stringify(objects)]);
    }

    const counts = await client.query(
      `select
         (select count(*) from public.layers where user_id = $1) as layers,
         (select count(*) from public.map_objects where user_id = $1) as objects`,
      [ownerId],
    );

    await client.query('commit');

    return {
      layers: Number(counts.rows[0].layers),
      objects: Number(counts.rows[0].objects),
    };
  } catch (error) {
    await client.query('rollback').catch(() => {});
    throw error;
  } finally {
    await client.end();
  }
}

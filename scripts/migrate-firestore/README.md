# Firestore → Supabase workspace migration

Admin-only tool. It is deliberately outside the app: Firebase Admin and direct
Postgres credentials must never reach the browser bundle or the root app's
dependencies.

## Setup

```bash
cd scripts/migrate-firestore
npm install
```

Provide a Firebase service account (owner or admin) via
`--credentials <file.json>` or `GOOGLE_APPLICATION_CREDENTIALS`, and use the
Supabase **direct** database connection string (`Project settings → Database`)
via `--database-url` or `DATABASE_URL`. Do not use the pooler with a restricted
role or the anon key.

## Runbook

1. **Rehearse offline.** Export the snapshot and dry-run the transform:

   ```bash
   node migrate.mjs export --uid <firebase-uid> --out snapshots/<uid>.json
   node migrate.mjs import --snapshot snapshots/<uid>.json --dry-run \
     --report reports/<uid>-dry-run.json
   ```

   The dry run writes no rows. Check the report: every rejected record must be
   explained, and duplicate ids should be the ones you expect.

2. **Freeze writes.** Put the app in read-only mode (or ask the owner to close
   the tab) so no Firestore documents change between export and import.

3. **Re-export and import.** Never import the earlier snapshot after a change:

   ```bash
   node migrate.mjs export --uid <firebase-uid> --out snapshots/<uid>.json
   node migrate.mjs import --snapshot snapshots/<uid>.json \
     --database-url "$DATABASE_URL" --report reports/<uid>.json
   ```

   The import runs in one transaction and replaces only this owner's rows, so a
   failure or a rerun leaves a consistent result. An import is safe to repeat
   from the same snapshot; re-run step 3 until the report is clean.

4. **Verify.** The report's `destination` counts must equal `imported`. Spot
   check in the app with the owner's Firebase account: layers, object counts,
   ordering, and that map images still load.

5. **Unfreeze writes** and keep the snapshot and report files with the change
   record. The snapshot is the rollback artifact until Firestore is retired.

## What the import does

- Layers: `id`, `name`, `visible`, `style`, `sort_order` (array position).
- Objects: `id`, `layer_id`, `type`, `title`, `description`, `sort_order`, and
  every other field (geometry, `images`, `rotation`, `opacity`, `bounds`, …)
  preserved in the `payload` JSONB column.
- Object order: the layer's legacy `objectOrder` list reconciled with current
  members; members missing from that list are appended in loaded order.
- Duplicates: the `mapObjects` subcollection wins over the legacy inline
  `objects` array; each dropped copy is listed in the report.
- Rejected: objects with a missing/duplicate id, an unknown layer, or an
  unknown type. They are reported, not imported, and the CLI exits non-zero so
  they cannot be missed.

## Tests

```bash
npm test                                  # transform fixtures (no infrastructure)
MIGRATION_TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres \
  node --test import-workspace.test.mjs   # idempotent import + rollback
```

The integration test writes to the database it is given; point it at a local
`supabase start` instance, never production.

## Role claim

Phase 1 needs `role: authenticated` on the owner's Firebase account so
Supabase's third-party Firebase provider maps the token to a Postgres role:

```bash
node set-role-claim.mjs --uid <firebase-uid>
```

The account must sign in again (or refresh its ID token) afterwards. See
[`docs/supabase-setup.md`](../../docs/supabase-setup.md).

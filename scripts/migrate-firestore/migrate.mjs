#!/usr/bin/env node
/**
 * Admin-only Firestore -> Supabase Postgres workspace migration.
 *
 *   node migrate.mjs export --uid <uid> --out snapshot.json
 *   node migrate.mjs import --snapshot snapshot.json --database-url <url> [--report report.json] [--dry-run]
 *
 * See README.md in this directory for the runbook.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { importWorkspace } from './import-workspace.mjs';
import { summarizeReport, transformSnapshot } from './transform.mjs';

const DEFAULT_USER_COLLECTION = 'users';
const DEFAULT_OBJECTS_COLLECTION = 'mapObjects';

const HELP = `Usage:
  node migrate.mjs export --uid <firebase-uid> --out <snapshot.json> [--credentials <service-account.json>]
  node migrate.mjs import --snapshot <snapshot.json> --database-url <postgres-url> [--report <report.json>] [--dry-run]

export reads the owner's Firestore profile, the mapObjects subcollection, and
the legacy inline objects array into a JSON snapshot.

import validates the snapshot, replaces that owner's rows in one transaction,
and writes a report with source/destination counts, duplicates, and rejections.

Credentials:
  Firestore export uses --credentials or GOOGLE_APPLICATION_CREDENTIALS.
  The Postgres import uses --database-url or DATABASE_URL. Use the direct
  connection string from Supabase (project settings -> Database), never the app
  anon key.`;

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const options = {};
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index];
    if (!arg.startsWith('--')) throw new Error(`Unexpected argument: ${arg}`);
    const key = arg.slice(2);
    if (key === 'dry-run') {
      options.dryRun = true;
      continue;
    }
    const value = rest[index + 1];
    if (value === undefined || value.startsWith('--')) {
      throw new Error(`Missing value for --${key}`);
    }
    options[key] = value;
    index += 1;
  }
  return { command, options };
}

async function readFirestoreSnapshot({ uid, credentials }) {
  const { applicationDefault, cert, initializeApp } = await import('firebase-admin/app');
  const { getFirestore } = await import('firebase-admin/firestore');

  const credential = credentials
    ? cert(JSON.parse(readFileSync(credentials, 'utf8')))
    : applicationDefault();
  const app = initializeApp({ credential });
  const db = getFirestore(app);

  const profileRef = db.collection(DEFAULT_USER_COLLECTION).doc(uid);
  const profile = await profileRef.get();
  const objectDocs = await profileRef.collection(DEFAULT_OBJECTS_COLLECTION).get();

  return {
    uid,
    user: profile.exists ? profile.data() : null,
    // The document id is authoritative even if a stored copy disagrees.
    mapObjects: objectDocs.docs.map((doc) => ({ ...doc.data(), id: doc.id })),
  };
}

function writeJson(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

async function runExport(options) {
  const uid = options.uid;
  if (!uid) throw new Error('export needs --uid');
  const out = options.out;
  if (!out) throw new Error('export needs --out');

  const snapshot = await readFirestoreSnapshot({ uid, credentials: options.credentials });
  writeJson(out, snapshot);

  console.log(`Exported owner ${uid} to ${out}`);
  console.log(
    `  layers: ${Array.isArray(snapshot.user?.layers) ? snapshot.user.layers.length : 0}, ` +
      `mapObjects: ${snapshot.mapObjects.length}, ` +
      `legacy objects: ${Array.isArray(snapshot.user?.objects) ? snapshot.user.objects.length : 0}`,
  );
}

async function runImport(options) {
  const snapshotPath = options.snapshot;
  if (!snapshotPath) throw new Error('import needs --snapshot');

  const connectionString = options['database-url'] ?? process.env.DATABASE_URL;
  if (!connectionString && !options.dryRun) {
    throw new Error('import needs --database-url or DATABASE_URL (use --dry-run to skip the database)');
  }

  const snapshot = JSON.parse(readFileSync(snapshotPath, 'utf8'));
  const { ownerId, layers, objects, report } = transformSnapshot(snapshot);

  if (!options.dryRun) {
    report.destination = await importWorkspace({ connectionString, ownerId, layers, objects });
  }

  const reportPath = options.report ?? `migration-report-${ownerId}.json`;
  writeJson(reportPath, report);

  console.log(summarizeReport(report));
  console.log(`\n${options.dryRun ? 'Dry run: no rows written.' : 'Import committed.'}`);
  console.log(`Report: ${reportPath}`);

  if (report.rejected.length > 0) {
    console.log('\nReview the rejected records before confirming the migration.');
    process.exitCode = 2;
  }
}

async function main() {
  const { command, options } = parseArgs(process.argv.slice(2));

  if (command === undefined || command === '--help' || command === 'help') {
    console.log(HELP);
    return;
  }
  if (command === 'export') return runExport(options);
  if (command === 'import') return runImport(options);

  throw new Error(`Unknown command: ${command}\n\n${HELP}`);
}

main().catch((error) => {
  console.error(`\nMigration failed: ${error.message}`);
  process.exitCode = 1;
});

#!/usr/bin/env node
/**
 * Grant the owner's Firebase account the `role: authenticated` claim that
 * Supabase's third-party Firebase provider maps to a Postgres role.
 *
 *   node set-role-claim.mjs --uid <firebase-uid> [--credentials <service-account.json>]
 *
 * The account must sign in again afterwards (or refresh its ID token) for the
 * claim to reach Supabase.
 */
import { readFileSync } from 'node:fs';

function parseArgs(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help') {
      options.help = true;
      continue;
    }
    if (!arg.startsWith('--')) throw new Error(`Unexpected argument: ${arg}`);
    const key = arg.slice(2);
    const value = argv[index + 1];
    if (value === undefined || value.startsWith('--')) {
      throw new Error(`Missing value for --${key}`);
    }
    options[key] = value;
    index += 1;
  }
  return options;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));

  if (options.help) {
    console.log('Usage: node set-role-claim.mjs --uid <firebase-uid> [--credentials <service-account.json>]');
    return;
  }
  if (!options.uid) throw new Error('Missing --uid');

  const { applicationDefault, cert, initializeApp } = await import('firebase-admin/app');
  const { getAuth } = await import('firebase-admin/auth');

  const credential = options.credentials
    ? cert(JSON.parse(readFileSync(options.credentials, 'utf8')))
    : applicationDefault();
  const app = initializeApp({ credential });
  const auth = getAuth(app);

  const user = await auth.getUser(options.uid);
  const claims = { ...(user.customClaims ?? {}), role: 'authenticated' };
  await auth.setCustomUserClaims(options.uid, claims);

  console.log(`Set custom claims on ${options.uid}: ${JSON.stringify(claims)}`);
  console.log('The account must sign in again (or refresh its ID token) before Supabase accepts it.');
}

main().catch((error) => {
  console.error(`Failed to set the role claim: ${error.message}`);
  process.exitCode = 1;
});

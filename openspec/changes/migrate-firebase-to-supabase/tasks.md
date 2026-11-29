# Tasks

## 1. Postgres schema and access control

- [x] 1.1 Add Supabase local configuration and versioned migrations for `layers` and `map_objects`, including text IDs, JSONB style/object payloads, per-user keys, same-owner layer foreign keys, cascade deletion, sort-order columns, and owner/order indexes; verify `supabase db reset` applies the schema cleanly.
- [x] 1.2 Add RLS policies for Firebase-token Phase 1 access that validate the configured Firebase issuer, audience, and text `sub`; set the owner's `role: authenticated` custom claim and refresh the token; align Storage RLS with the Firebase UID text claim instead of relying on `auth.uid()`; verify owner access and reject a different UID and Firebase project using policy tests.
- [x] 1.3 Add transactional, security-invoker database functions for layer reorder, object reorder, and cross-layer object moves; verify position uniqueness and rollback behavior with database tests.
- [x] 1.4 Add a transactional full-workspace replacement function that removes omitted rows and writes the supplied workspace; verify replacement, empty-workspace, invalid membership, and rollback cases.
- [x] 1.5 Document local database setup, production migrations, Firebase third-party auth, role-claim setup, RLS behavior, and required Supabase project configuration; verify the documented setup commands and policy names match the checked-in migrations.

## 2. Firestore data migration utility

- [x] 2.1 Create an isolated admin-side migration tool that reads a Firestore snapshot, including the root layers array, `mapObjects` subcollection, and legacy inline `objects`; validate records, preserve string IDs and payloads, derive layer/object sort positions, and prefer subcollection rows on duplicate object IDs; verify transformations with representative fixtures.
- [x] 2.2 Import the snapshot into Postgres in one transaction, replacing only the target owner's destination data so reruns are deterministic; keep Firebase Admin and database credentials outside the browser bundle and root app dependencies; verify rollback on invalid rows and idempotent results on a repeated fixture import.
- [x] 2.3 Add a migration report with source/destination counts, duplicate handling, rejected records, and representative samples, plus a runbook for export, quiet-period execution, review, and rollback; verify the runbook commands against the utility's help output.
- [ ] 2.4 Run the utility against a Firestore snapshot and review layer/object counts, IDs, layer membership, ordering, image references, and sample geometries before enabling Phase 1 writes; record the reviewed report with the rollout notes.

## 3. Phase 1: Supabase Postgres with Firebase Auth

- [x] 3.1 Move workspace CRUD into a backend-neutral persistence module backed by Supabase Postgres while retaining Firebase Auth as the token provider; update `use-workspace.ts` to restore and persist rows by Firebase UID; verify persistence tests cover load, CRUD, imports, layer cascade behavior, and sign-out reset.
- [x] 3.2 Persist layer order, object order, and cross-layer moves through the database functions, and make `replaceAll` use the transactional replacement operation; verify tests cover reload order, atomic move/reorder calls, and deletion of rows omitted by replacement.
- [x] 3.3 Keep map image uploads and deletes on Supabase Storage, verify Phase 1 RLS for existing and attachment paths with Firebase tokens, and surface persistence/RPC failures through the existing error reporting; verify Storage and workspace persistence regression tests.
- [x] 3.4 Update configuration and setup documentation for Phase 1 environment variables, Firebase token claims, Supabase Auth third-party integration, and rollback checkpoints; verify no Firestore workspace reads or writes remain in the active application data path.

## 4. Phase 2: Supabase Auth cutover

- [x] 4.1 Add Supabase Auth session observation, Google sign-in, email/password registration and sign-in, sign-out, and auth error display; verify auth component and session tests cover success, failure, cancellation, and signed-out workspace clearing.
- [x] 4.2 Add an admin-only owner cutover utility that records the Supabase Auth user ID, sets trusted `app_metadata.firebase_uid`, and transactionally remaps `layers` and `map_objects` ownership from the Firebase UID; verify it is safe to rerun and leaves counts and foreign keys intact.
- [x] 4.3 Update Storage RLS to authorize unchanged `users/<Firebase UID>/...` paths through trusted `app_metadata.firebase_uid`; verify the owner can read/upload/delete existing paths and another Supabase user cannot access them.
- [x] 4.4 Switch the client Supabase token provider from Firebase to the Supabase Auth session, remove Firebase app/auth imports and the token bridge, and remove the root `firebase` dependency and Firebase environment configuration; verify build and test suites pass with no runtime Firebase imports.
- [x] 4.5 Update README and deployment documentation for Supabase-only Auth, Google provider setup, the one-time email/password reset, legacy UID metadata, Storage policies, and cutover recovery; verify all documented environment variables and sign-in steps match the final client.

## 5. Cutover verification and retirement

- [ ] 5.1 Perform the Phase 1 quiet-window cutover and verify Google sign-in, workspace load/save, import, full replacement, layer/object order, and map image operations before stopping Firestore writes; retain a dated Firestore backup.
- [ ] 5.2 Perform the Phase 2 owner account cutover and verify Google identity, one-time email/password reset, Postgres ownership, and existing Storage URLs before removing Firebase client configuration.
- [ ] 5.3 Complete an end-to-end regression pass for workspace behavior, RLS isolation, imported projects, and Storage ownership; verify the production app uses only Supabase services and capture the final migration counts.
- [ ] 5.4 After the agreed soak period, export a final Firebase backup, manually retire the Firebase project, and verify production sign-in, data access, and Storage operations continue to work.

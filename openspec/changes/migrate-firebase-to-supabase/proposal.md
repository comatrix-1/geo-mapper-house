# Proposal

## Why

The app currently needs Firebase for authentication and workspace data, plus Supabase for image storage. Consolidating these services in Supabase removes the Firebase token bridge and simplifies operations for this personal, single-user CRUD application, while preserving its existing cloud behavior and data.

## What Changes

- Move workspace persistence from Firestore to Supabase Postgres, using relational layer and map-object rows with per-user ownership, cascading layer deletion, and object display ordering.
- Add a one-off, repeatable migration utility for the existing Firestore workspace, including legacy inline objects, with verification before cutover.
- Keep Firebase Auth during the data migration phase. Configure Supabase to accept Firebase tokens and enforce row access by Firebase project and UID; grant the existing Firebase user the `authenticated` role claim.
- Replace Firebase Auth with Supabase Auth after the Postgres cutover. Preserve existing Storage object paths by retaining the Firebase UID as trusted Supabase `app_metadata` and using it in Storage RLS policies.
- Remove Firebase SDK usage and the Firebase-to-Supabase token bridge after the auth cutover; document Firebase project retirement after a soak period.
- Correct full-workspace replacement so removed cloud objects do not remain orphaned.

## Capabilities

### New Capabilities

- `cloud-workspace-persistence`: Per-user relational persistence of layers and map objects, including ordering, CRUD, imports, and safe full-workspace replacement.
- `user-auth`: Google and email/password sign-in through Supabase Auth, including the staged Firebase identity transition and access to existing user-owned Storage files.

### Modified Capabilities

None.

## Impact

- **Application:** `src/utils/firebase.ts`, `src/utils/supabase.ts`, `src/hooks/use-workspace.ts`, `src/hooks/use-auth-user.ts`, `src/components/AuthWidget.tsx`, `src/main.tsx`, and workspace mutation flows in `src/App.tsx`.
- **Database:** Supabase migrations for `layers`, `map_objects`, indexes, foreign keys, RLS policies, and an atomic object reorder/move function.
- **Migration tooling:** A privileged one-off Firestore export/transform/import utility and verification steps; service credentials remain outside the client bundle and source control.
- **Storage/Auth configuration:** Firebase third-party auth during Phase 1; Supabase Auth metadata and Storage RLS for unchanged `users/<Firebase UID>/...` paths after Phase 2.
- **Dependencies and docs:** Remove Firebase packages and Firebase setup instructions after cutover; document Supabase setup, migration, rollback checkpoints, and post-soak Firebase retirement.

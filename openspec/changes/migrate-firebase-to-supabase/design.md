# Design

## Context

See proposal.md for the motivation and scope. Workspace persistence currently lives in `src/utils/firebase.ts`: one Firestore user document stores the layers array and a `mapObjects` subcollection stores objects. The loader also recognizes legacy objects embedded in the user document. `use-workspace.ts` persists edits optimistically; full project replacement currently writes the replacement without deleting omitted cloud records. Supabase Storage already holds map images and receives Firebase ID tokens through an access-token callback.

The app has no Firestore realtime listeners. Its layers and object data use string IDs, discriminated object types with varied geometry, optional image metadata, and explicit display ordering. Authentication supports Google and email/password. Existing storage paths are rooted at the Firebase UID.

## Goals / Non-Goals

**Goals:**

- Preserve current workspace, sign-in, import/export, and image-storage behavior through a staged cutover.
- Use database constraints and Row Level Security (RLS) to enforce ownership and layer membership.
- Make ordering, cross-layer moves, and full-workspace replacement reliable database operations.
- Keep the migration repeatable, verifiable, and reversible before the application resumes writes to Postgres.

**Non-Goals:**

- Realtime subscriptions, collaborative editing, or multi-user sharing.
- PostGIS or spatial queries; coordinates remain in JSONB geometry.
- Moving or renaming existing Storage objects.
- A mass user import. The project has one owner; the email/password account uses a one-time reset.
- Deleting the Firebase project automatically. Retirement follows a manual soak-period review.

## Decisions

### D1. Use relational workspace tables and JSONB for variable object payloads

Create `layers` and `map_objects` tables. Both use a text `id` and text `user_id` so existing string identifiers can be preserved exactly during migration. `layers` stores stable common fields (`name`, `visible`, `style`) plus an integer `sort_order`. `map_objects` stores `layer_id`, `type`, `title`, `description`, an integer `sort_order`, and a JSONB payload for type-specific geometry and optional fields such as rotation, opacity, image references, and storage ownership metadata. Keep layer style as JSONB because it is a small structured value not queried independently.

Add a composite key/foreign key on `(user_id, layer_id)` so an object cannot reference another user's layer. Deleting a layer cascades to its objects. Add indexes supporting owner-scoped reads and ordered layer/object reads.

Alternative: separate tables or coordinate columns for each geometry type. Rejected for this migration because the UI consumes a discriminated union, geometry fields vary by type, and there are no spatial queries. JSONB preserves the full payload with less transformation risk while common relations and ordering remain relational.

### D2. Keep owner IDs as text and change the owner value only at the auth cutover

During Phase 1, `user_id` equals the Firebase UID from the verified token's `sub` claim. RLS checks the token issuer, audience, and subject; it does not cast Firebase UIDs through `auth.uid()` because Firebase UIDs are not guaranteed to be UUIDs. Give the existing Firebase user a trusted `role: authenticated` custom claim and refresh the token after setting it. Configure Supabase's Firebase third-party integration for the expected Firebase project.

Use the same text-claim ownership check for Storage during Phase 1. Review the current policies, which use `auth.uid()`, and change them if Firebase UIDs cannot safely pass through that UUID helper. After Supabase Auth is active, update workspace `user_id` values from the Firebase UID to the new Supabase Auth user ID in one database transaction. Keep the old UID in server-controlled Supabase `app_metadata.firebase_uid`. Storage policies compare existing `users/<Firebase UID>/...` paths against this claim. Never use user-editable metadata for authorization. This retains current object paths and public URLs without copying files.

Alternative: move all Storage files to new Supabase UID folders. Rejected because it would require copying files and rewriting URLs and saved storage paths for no user-facing benefit.

### D3. Use sort-order columns for both layers and objects

Store each layer's display position in `layers.sort_order` and each object's position in `map_objects.sort_order`, unique within the relevant owner/layer scope. Translate existing array positions into integer positions during initial migration. Treat the reconciled legacy `objectOrder` array as the source for object order, appending actual layer members omitted from that array in their current loaded order.

Alternative: keep an ID array on each layer in JSONB. Rejected because it duplicates object membership, needs stale-ID reconciliation, and cannot use relational constraints for ordering.

### D4. Persist ordering changes through transactional Postgres functions

Provide narrowly scoped Postgres functions for reordering layers, reordering objects, and moving an object between layers. Each function validates ownership, updates membership and all affected positions in one transaction, and runs with the caller's RLS context (security invoker). Grant execution only to the authenticated role. The client applies its existing optimistic state transition, then calls one function for the corresponding persistence operation.

This avoids partial order updates from separate client requests and preserves current reorder and move semantics. Plain per-row updates were considered, but a network failure between writes could leave gaps or duplicate positions across layers.

### D5. Make full-workspace replacement transactional

Use one database function for `replaceAll`: validate the submitted workspace, replace the caller's current layers and objects, and commit as one transaction. Imported workspace IDs and object payloads remain as provided by the project file; regular import continues to assign fresh IDs and merge. This fixes the existing orphan-record behavior and prevents a failed write from leaving a half-replaced workspace.

### D6. Migrate Firestore data in a privileged, repeatable one-off utility

Use an admin-side Node utility with Firebase Admin credentials and a direct Postgres connection. Keep credentials in local ignored files or environment variables; never expose a service-role key or database password to the browser. The utility reads the owner document, layers array, `mapObjects` subcollection, and any legacy inline objects. For duplicate object IDs, the subcollection record is canonical. Validate referential integrity and payload shape before writing.

Import with preserved IDs and derived sort positions in a database transaction. Make reruns deterministic: replace the target owner's data from the captured Firestore snapshot rather than accumulating rows. Emit counts and a concise sample verification report; do not delete or mutate the Firestore source during migration.

Alternative: a browser-side migration. Rejected because it would expose privileged write credentials and cannot reliably perform an atomic, complete migration.

### D7. Keep the cutover in explicit phases

**Phase 1 — data:** Add schema and RLS, configure Firebase third-party auth and the `authenticated` claim, migrate the quieted workspace, verify counts and samples, then deploy Postgres persistence while Firebase Auth remains. Firestore remains an untouched rollback source during the initial verification window.

**Phase 2 — auth:** Configure Supabase Google and email/password providers. The owner signs in with the same verified Google email, and completes a one-time reset for the email/password account. Set trusted `firebase_uid` app metadata, remap workspace `user_id` values transactionally, validate database and Storage access, then switch the client auth listener and sign-in UI to Supabase Auth. Remove Firebase dependencies and the token bridge only after successful verification.

**Phase 3 — retirement:** Keep Firebase available, read-only, through a soak period. After confirming production behavior and retaining a final export, retire the Firebase project manually.

Rollback before Phase 1 writes resume is a client rollback to Firestore with the source intact. After Postgres writes begin, export or reverse-copy those writes before reverting the client; otherwise new workspace edits would be lost. Do not delete Firebase data during the cutover.

### D8. Keep a backend-neutral persistence boundary

Move workspace read/write operations out of `src/utils/firebase.ts` into a dedicated workspace persistence module backed by the existing Supabase client. During Phase 1 Firebase remains only for auth, and its access token remains the Supabase access token. In Phase 2, the same Supabase client uses the Supabase Auth session token. Keep React workspace actions and optimistic state transitions independent of the backend SDK.

For authentication, replace direct Firebase imports in `main.tsx`, `use-auth-user.ts`, and `AuthWidget.tsx` with a small Supabase Auth module. Remove Firebase initialization, error handling, environment variables, and packages after the Phase 2 cutover.

## Risks / Trade-offs

- [Firebase tokens without the expected `role` claim execute as `anon`, and a token from another Firebase project could otherwise reach the API] → Configure the exact Firebase project in Supabase, set the owner's `authenticated` claim, enforce issuer/audience/subject in Phase 1 RLS, and test both allowed and rejected identities.
- [The verified owner account's Google email or email/password recovery may not match expectations] → Confirm both provider credentials before cutover; keep the Firestore source and Firebase login available until Supabase sign-in, workspace access, and Storage access are verified.
- [Changing `user_id` at auth cutover could strand data if only some tables are remapped] → Update layers and objects in one transaction and verify counts plus ownership before switching the client.
- [A stale Firebase UID in Storage paths could be used to access another owner's files if claim handling is weak] → Populate `firebase_uid` through the Admin API only, use `app_metadata` rather than user metadata, and scope Storage RLS by bucket, path prefix, and trusted claim.
- [Legacy inline objects and subcollection objects may overlap] → Deterministically prefer subcollection rows for matching IDs and report distinct imported counts before cutover.
- [Optimistic UI can hide a database operation failure] → Preserve existing error reporting, ensure RPC errors are surfaced, and include persistence regression scenarios for replace, reorder, and move.
- [Layer order currently lives in the array and may not be persisted by the existing reorder action] → Add explicit layer sort-order persistence and verify it survives a reload.

## Migration Plan

1. Add versioned SQL migrations for tables, constraints, indexes, RLS, and transactional functions; apply them to a non-production Supabase project first.
2. Prepare Firebase third-party auth, the owner `authenticated` custom claim, and development credentials without changing client persistence.
3. Run the one-off migration against a Firestore snapshot while the app is quiet. Review counts, IDs, layer memberships, order, and representative object payloads. Repeat safely if needed.
4. Deploy Phase 1 code and verify sign-in, workspace CRUD, imports, replacement, ordering, and Storage operations. Retain Firestore as the rollback source and stop its writes after cutover verification.
5. Create/configure the Supabase Auth owner account, set trusted legacy UID metadata, remap workspace ownership transactionally, and validate Google, email/password, database RLS, and Storage access.
6. Deploy Phase 2 client code, remove Firebase package/configuration references, then observe through the agreed soak period.
7. Export a final Firebase backup and retire Firebase manually after the soak period.

## Open Questions

None. The project is a single-owner app and the migration follows the scope and staged identity approach already captured in Issue 9.

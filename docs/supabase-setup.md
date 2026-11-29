# Supabase setup

Workspace data (layers and map objects) lives in Supabase Postgres and map
images live in Supabase Storage. Authentication is staged: Phase 1 keeps
Firebase Auth, and Phase 2 moves sign-in to Supabase Auth. See the
[migration runbook](./firebase-migration-runbook.md) for the cutover order.

## Local database

Prerequisites: Docker and the Supabase CLI.

```bash
supabase start
supabase db reset   # applies supabase/migrations and supabase/seed.sql
supabase test db    # pgTAP tests in supabase/tests
```

`supabase start` prints the local API URL and keys. Point the app at them:

```bash
VITE_SUPABASE_URL=http://127.0.0.1:54321
VITE_SUPABASE_KEY=<publishable key from `supabase status`>
```

During Phase 1 the app also needs the Firebase environment variables from
`.env.example`, and Firebase Auth must be the local token source:

```toml
# supabase/config.toml
[auth.third_party.firebase]
enabled = true
project_id = "your-firebase-project-id"
```

Local keys are shared defaults; never reuse them in a hosted project.

## Migrations

| Migration | Purpose |
| --- | --- |
| `20261113000001_workspace_schema.sql` | `layers` and `map_objects` tables, composite owner keys, same-owner layer foreign key with cascade delete, deferred sort-order uniqueness, `updated_at` triggers |
| `20261113000002_phase1_auth.sql` | Private auth config, owner resolvers, workspace and Storage RLS for Firebase tokens |
| `20261113000003_workspace_functions.sql` | `reorder_layers`, `reorder_objects`, `move_object`, `replace_workspace` |
| `20261113000004_phase2_auth_cutover.sql` | Supabase Auth Storage policies and the admin-only `cutover_owner` function |

Apply them to a hosted project with:

```bash
supabase link --project-ref <project-ref>
supabase db push
```

Do not run `db push` with Phase 2 changes until the cutover step is scheduled:
`cutover_owner` is what switches token identity, and it runs as an explicit
quiet-window action (see the runbook).

## Firebase third-party auth (Phase 1)

1. Supabase dashboard → **Authentication → Third-Party Auth** → add the Firebase
   project with its **Project ID**.
2. Register the project id with the database, because RLS validates the token
   issuer and audience itself:

   ```sql
   update app_private.auth_config
      set firebase_project_id = '<project-id>';
   ```

   Until this value is set, every workspace and Storage request is denied.

3. Give the owner's Firebase account the trusted role claim. Supabase's
   third-party auth maps the token's `role` claim to a Postgres role; without
   it the request runs as `anon` and RLS rejects it. From the migration utility
   directory:

   ```bash
   node set-role-claim.mjs --uid <firebase-uid>
   ```

4. Sign out and back in (or call `getIdToken(true)`) so the refreshed token
   carries `role: authenticated`.

`app_private.auth_config.firebase_project_id` and the Supabase third-party
provider must name the same Firebase project; a token from any other project
resolves to no owner.

## Identity resolution

`app_private.current_owner_id()` returns the workspace owner for a request:

- `owner_source = 'firebase'` (default): the token must come from the
  configured Firebase project, carry `role: authenticated`, and its `sub` is
  returned as text. Firebase UIDs are not UUIDs, so they are never cast through
  `auth.uid()`.
- `owner_source = 'supabase_auth'`: returns `auth.uid()`.

`app_private.current_storage_owner_id()` returns the Firebase UID that Storage
paths are rooted at: the token `sub` in Phase 1, and
`app_metadata.firebase_uid` after the cutover. `app_metadata` is trusted
(Admin API only), unlike user-editable metadata.

## Row Level Security

Workspace tables have RLS enabled for `authenticated` only; `anon` has no
grants. Each table has four policies:

- `layers: owner reads` / `layers: owner inserts` / `layers: owner updates` /
  `layers: owner deletes`
- `map objects: owner reads` / `map objects: owner inserts` /
  `map objects: owner updates` / `map objects: owner deletes`

Every policy compares `user_id` with `app_private.current_owner_id()`, so a
request can only read or write its own rows. Layer membership is additionally
enforced by the composite foreign key: an object referencing another owner's
layer fails the write.

The four database functions are `security invoker` (RLS applies to the caller)
and granted to `authenticated` only.

## Storage

The `map-images` bucket is public because saved map objects store public URLs.
Policies are restricted to the owner's `users/<Firebase UID>/...` prefix:

- `map images: owner reads metadata`
- `map images: owner uploads`
- `map images: owner updates`
- `map images: owner deletes`

Each policy requires `bucket_id = 'map-images'` and
`(storage.foldername(name))[2] = app_private.current_storage_owner_id()`.

## Verifying the database

```bash
supabase db reset && supabase test db
```

The suites cover schema constraints, ordered moves, replacement rollback, RLS
isolation by owner and project, Storage path ownership, and the owner cutover
(remap, trusted metadata, idempotent rerun).

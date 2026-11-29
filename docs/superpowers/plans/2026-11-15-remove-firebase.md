# Remove Firebase Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove Firebase entirely — the npm package, the Phase 1/Phase 2 migration scaffolding, and all stale Firebase references — leaving Supabase Auth as the sole identity provider.

**Architecture:** The database's `auth_config.owner_source` is flipped to `'supabase_auth'` with a new migration that also drops the Firebase-only columns and simplifies `current_owner_id()` to call `auth.uid()` directly. The Phase 1 and Phase 2 migration files are retired (replaced, not deleted) so the history stays honest. On the TypeScript side, `firebase` is removed from `package.json`, stale comments are updated, and `AuthWidget` drops its one reference to the Firebase-only `user.photoURL` field.

**Tech Stack:** Supabase Auth (`@supabase/supabase-js`), PostgreSQL RLS, Vite/React 19, TypeScript

**Spec:** N/A — this plan implements cleanup decided interactively; see conversation context.

## Global Constraints

- Do not change any application logic, only remove Firebase-specific code and comments.
- Keep all existing Supabase Auth flows (email/password, Google OAuth) unchanged.
- Keep all RLS policies structurally identical; only simplify their implementation functions.
- `firebase` package must not appear in `package.json` after Task 1.
- `npm run build` and `npm run test` must pass after every task.

## Review Focus

- RLS policies must still reject unauthenticated requests after `current_owner_id()` is simplified — the `null` path must remain.
- Storage policies must still allow an authenticated user to write `users/<their-uid>/...` paths after the `current_storage_owner_id()` simplification.
- `AuthWidget` must render the logged-in user's display name or email without crashing after removing the `photoURL`/`displayName` Firebase-only fields.
- The workspace functions (`reorder_layers`, `replace_workspace`, etc.) still call `app_private.current_owner_id()` — they must keep working after the function body changes.
- Tests that set `owner_source = 'firebase'` will be broken by the schema change; they must be rewritten against the simplified `'supabase_auth'`-only schema.

---

## Task 1: Remove Firebase npm package and fix `auth_config` immediately

**Files:**
- Modify: `package.json`
- Modify: `supabase/migrations/20261113000002_phase1_auth.sql` — retire in place (replace body with a comment)
- Create: `supabase/migrations/20261115000001_supabase_auth_only.sql`

**Interfaces:**
- Produces: `app_private.current_owner_id() → text` returning `auth.uid()::text` or `null`; `app_private.current_storage_owner_id() → text` returning `auth.uid()::text` or `null`; `auth_config.owner_source` permanently `'supabase_auth'`

- [ ] **Step 1: Remove the Firebase package**

```bash
npm uninstall firebase
```

- [ ] **Step 2: Verify no import of `firebase` remains in `src/`**

```powershell
Get-ChildItem -Path src -Recurse -Include "*.ts","*.tsx" | Select-String "from ['\"]firebase"
```
Expected: no output.

- [ ] **Step 3: Run build to confirm it passes without Firebase**

```bash
npm run build
```
Expected: exits 0.

- [ ] **Step 4: Retire the Phase 1 migration in place**

Replace the entire body of `supabase/migrations/20261113000002_phase1_auth.sql` with:

```sql
-- RETIRED: Phase 1 Firebase-token auth. Superseded by
-- 20261115000001_supabase_auth_only.sql which simplifies
-- current_owner_id() to use auth.uid() directly.
-- This file is kept so migration history is not rewritten.
```

- [ ] **Step 5: Create `supabase/migrations/20261115000001_supabase_auth_only.sql`**

The migration must:
1. Drop the `firebase_project_id` column from `app_private.auth_config`.
2. Simplify the `owner_source` check constraint to only allow `'supabase_auth'`.
3. Update the `owner_source` value on the singleton row to `'supabase_auth'`.
4. Replace `app_private.current_owner_id()` with a body that returns `nullif(auth.uid()::text, '')`.
5. Replace `app_private.current_storage_owner_id()` with a body that returns `nullif(auth.uid()::text, '')`.
6. Re-grant execute on both functions to `authenticated` (grants survive `create or replace`, but explicit re-grants are defensive).

- [ ] **Step 6: Commit**

```bash
git add package.json package-lock.json supabase/migrations/
git commit -m "feat: remove firebase package and simplify auth_config to supabase_auth only"
```

---

## Task 2: Update TypeScript source — stale comments and types

**Files:**
- Modify: `src/hooks/use-auth-user.ts`
- Modify: `src/utils/supabase.ts`
- Modify: `src/utils/workspaceState.ts`
- Modify: `src/App.tsx`
- Modify: `src/types.ts`

**Interfaces:**
- Consumes: `useAuthUser()` returning `User | null` from `@supabase/supabase-js` (unchanged)
- Produces: same exports, all stale Phase 1/Firebase comments removed; `MapObjectImage.storageOwnerId` JSDoc updated to say "Supabase Auth user id"

- [ ] **Step 1: Clean `src/hooks/use-auth-user.ts`**

Replace the JSDoc comment (lines 5–10) with:

```ts
/**
 * Observes the Supabase Auth session and returns the current user, or null
 * when signed out.
 */
```

Remove the two inline comments inside `useEffect` that mention Phase 1, Firebase token, and `getFirebaseAccessToken()`. The effect body itself is correct and stays unchanged.

- [ ] **Step 2: Clean `src/utils/supabase.ts`**

Replace the two-line comment at the top of the file (lines 4–6) with:

```ts
// Supabase is used for database persistence, object storage, and authentication.
```

Replace the JSDoc on `uploadMapImage` (line 43) — remove the sentence "Supabase receives the signed-in Firebase user's ID token."

- [ ] **Step 3: Clean `src/utils/workspaceState.ts`**

In the module JSDoc (line 5), replace "Firebase makes them" with "React makes them".

- [ ] **Step 4: Clean `src/App.tsx`**

In the composition root JSDoc (line 28), replace:
```
 * - useAuthUser:   Firebase auth session (observer)
```
with:
```
 * - useAuthUser:   Supabase Auth session (observer)
```

- [ ] **Step 5: Clean `src/types.ts`**

Replace the JSDoc on `MapObjectImage.storageOwnerId` (line 25):
```ts
/** Firebase UID of the user who uploaded the file, for ownership-scoped cleanup. */
```
with:
```ts
/** Supabase Auth user id of the user who uploaded the file, for ownership-scoped cleanup. */
```

- [ ] **Step 6: Run build**

```bash
npm run build
```
Expected: exits 0.

- [ ] **Step 7: Commit**

```bash
git add src/
git commit -m "chore: remove stale Firebase references from comments and types"
```

---

## Task 3: Fix `AuthWidget` — remove Firebase-only user fields

**Files:**
- Modify: `src/components/AuthWidget.tsx`

**Interfaces:**
- Consumes: `user: User | null` from `@supabase/supabase-js`
- Produces: same component; logged-in view uses `user.user_metadata.avatar_url` for the avatar (populated by Google OAuth) and `user.user_metadata.full_name ?? user.email` for the display name

Supabase's `User` type has no `photoURL` or `displayName` fields (those are Firebase). After Google OAuth, Supabase populates `user.user_metadata.avatar_url` and `user.user_metadata.full_name`.

- [ ] **Step 1: Update the logged-in branch of `AuthWidget`**

In the `if (user)` return block, replace:
```tsx
{user.photoURL ? (
  <img
    src={user.photoURL}
    ...
  />
) : (
  <div ...><UserIcon size={16} /></div>
)}
```
with:
```tsx
{user.user_metadata?.avatar_url ? (
  <img
    src={user.user_metadata.avatar_url}
    alt="Profile"
    className="w-7 h-7 rounded-full border border-gray-200"
  />
) : (
  <div className="w-7 h-7 bg-blue-100 rounded-full flex items-center justify-center text-blue-600">
    <UserIcon size={16} />
  </div>
)}
```

Replace:
```tsx
{user.displayName || user.email || "User"}
```
with:
```tsx
{user.user_metadata?.full_name || user.email || "User"}
```

- [ ] **Step 2: Run build**

```bash
npm run build
```
Expected: exits 0.

- [ ] **Step 3: Run tests**

```bash
npm run test
```
Expected: exits 0, no failures.

- [ ] **Step 4: Commit**

```bash
git add src/components/AuthWidget.tsx
git commit -m "fix: use Supabase user_metadata fields instead of Firebase photoURL/displayName"
```

---

## Task 4: Rewrite database tests for Supabase-auth-only schema

**Files:**
- Modify: `supabase/tests/workspace_rls_test.sql`
- Modify: `supabase/tests/workspace_functions_test.sql`
- Modify: `supabase/tests/owner_cutover_test.sql`

**Interfaces:**
- Consumes: `app_private.current_owner_id()` now returns `auth.uid()::text` directly
- Produces: tests that pass against the simplified schema; `owner_cutover_test.sql` is retired (the cutover function is gone)

- [ ] **Step 1: Rewrite `workspace_rls_test.sql`**

The test currently sets `owner_source = 'firebase'` and mints fake Firebase JWTs. Replace the setup block so it:
- Sets a mock JWT using `set local request.jwt.claims` with a plain `sub` UUID (Supabase format).
- Removes all Firebase project ID references.
- Keeps the same behavioral assertions: owner can read/write their own rows, another user cannot, unauthenticated requests are denied.

- [ ] **Step 2: Rewrite `workspace_functions_test.sql`**

Replace the setup block that inserts `owner_source = 'firebase'` with one that inserts `owner_source = 'supabase_auth'` (or omits it, since that is now the only allowed value and the default).

- [ ] **Step 3: Retire `owner_cutover_test.sql`**

Replace its entire body with:

```sql
-- RETIRED: cutover_owner() function was removed in 20261115000001_supabase_auth_only.sql.
-- This file is kept so test history is not rewritten.
```

- [ ] **Step 4: Commit**

```bash
git add supabase/tests/
git commit -m "chore: rewrite db tests for supabase-auth-only schema, retire cutover test"
```

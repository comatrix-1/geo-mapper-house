# Spec Delta

## Purpose

Provides secure Google and email/password sign-in for the map application and preserves the user's workspace and owned image access while authentication moves from Firebase to Supabase.

## ADDED Requirements

### Requirement: Sign in with Google
The system SHALL let a user authenticate with their Google identity and restore the workspace associated with that user.

#### Scenario: Google sign-in succeeds
- **WHEN** a user completes Google sign-in
- **THEN** the app opens the workspace owned by the corresponding account

#### Scenario: Google sign-in is cancelled or fails
- **WHEN** Google authentication is cancelled or rejected
- **THEN** the user remains signed out and receives a sign-in error

### Requirement: Sign in with email and password
The system SHALL let a user register and sign in with an email address and password.

#### Scenario: Email account signs in
- **WHEN** a user submits valid email and password credentials
- **THEN** the app opens the workspace owned by that account

#### Scenario: Invalid credentials are rejected
- **WHEN** a user submits invalid email or password credentials
- **THEN** the user remains signed out and receives an authentication error

### Requirement: Migrate the existing account identity
The authentication cutover SHALL preserve the existing owner's account access and associate the Supabase identity with the workspace and Storage files created under the Firebase identity.

#### Scenario: Existing Google account is linked
- **WHEN** the owner signs in with the same Google email after the auth cutover
- **THEN** the owner reaches the migrated workspace and their previously uploaded images remain available

#### Scenario: Existing email/password account is reset
- **WHEN** the owner completes the one-time password reset required for the auth cutover
- **THEN** the owner can sign in to the Supabase account and reaches the migrated workspace

#### Scenario: Existing Storage paths remain accessible
- **WHEN** the Supabase-authenticated owner reads, uploads, or deletes files under their existing `users/<Firebase UID>/...` path
- **THEN** Storage RLS authorizes only the Supabase identity whose trusted account metadata maps to that Firebase UID

### Requirement: Clear local workspace on sign-out
The system SHALL clear the current user's workspace from the active app state when that user signs out.

#### Scenario: User signs out
- **WHEN** an authenticated user signs out
- **THEN** the active workspace is cleared and no prior user's data remains visible

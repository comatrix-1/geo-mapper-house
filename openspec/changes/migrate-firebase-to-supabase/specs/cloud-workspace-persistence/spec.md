# Spec Delta

## Purpose

Provides reliable per-user cloud persistence for map layers and objects using a relational workspace model, with access isolation, stable ordering, and migration from the existing Firestore workspace format.

## ADDED Requirements

### Requirement: Persist workspace layers and map objects
The system SHALL persist each user's layers and map objects as related records and restore the same workspace when that user signs in again.

#### Scenario: Load a saved workspace
- **WHEN** an authenticated user opens the app with a saved workspace
- **THEN** the app restores that user's layers and map objects with their saved properties and geometry

#### Scenario: Save workspace changes
- **WHEN** an authenticated user creates, edits, imports, or deletes a layer or map object
- **THEN** the change is persisted to that user's workspace and is restored on the next load

### Requirement: Isolate workspace records by user
The system SHALL restrict workspace reads and writes to the owner identified by the verified authentication token.

#### Scenario: User reads their own workspace
- **WHEN** a signed-in user loads workspace data
- **THEN** only records owned by that user's identity are returned

#### Scenario: User attempts to access another workspace
- **WHEN** a signed-in user requests another user's layer or object
- **THEN** the request is denied by the data access policy

### Requirement: Preserve layer membership and cascade deletion
Each map object SHALL belong to a layer owned by the same user, and deleting a layer SHALL remove its objects from persisted workspace data.

#### Scenario: Delete a layer with objects
- **WHEN** a user deletes one of their layers
- **THEN** the layer and all objects belonging to it are removed from cloud persistence

#### Scenario: Reject cross-owner layer membership
- **WHEN** a write associates an object with a layer owned by another user
- **THEN** the write is rejected

### Requirement: Persist object display order
The system SHALL preserve object order within each layer across loads, reorders, and moves between layers.

#### Scenario: Reorder objects within a layer
- **WHEN** a user moves an object to a new position in its layer
- **THEN** the new order is persisted as one atomic change and restored on the next load

#### Scenario: Move an object between layers
- **WHEN** a user moves an object to a position in another layer
- **THEN** its membership and the resulting source and target layer orders are persisted atomically

### Requirement: Persist layer display order
The system SHALL preserve the user's layer order across reloads and layer reorders.

#### Scenario: Reorder layers
- **WHEN** a user changes the order of layers
- **THEN** the new order is persisted and restored on the next load

### Requirement: Replace the persisted workspace without stale objects
The system SHALL make a full workspace replacement remove persisted layers and objects that are absent from the replacement while saving all replacement data.

#### Scenario: Replace workspace with a smaller project
- **WHEN** a user loads a project that omits layers or objects previously stored in the cloud
- **THEN** the persisted workspace contains the replacement data and no omitted records remain

### Requirement: Migrate existing Firestore workspace data
The migration SHALL preserve the user's layers and map objects, including legacy objects stored inline in the user document, before the app switches workspace reads and writes to Postgres.

#### Scenario: Migrate current Firestore layout
- **WHEN** the migration runs against a workspace with a root user document and a `mapObjects` subcollection
- **THEN** it imports the layer data and every distinct object into the matching Postgres workspace records while preserving record identifiers and object properties

#### Scenario: Migrate legacy inline objects
- **WHEN** the migration finds objects in the root user document's legacy `objects` array
- **THEN** it imports those objects and removes duplicate identifiers using the subcollection record as the canonical copy

#### Scenario: Verify migration before cutover
- **WHEN** the migration completes
- **THEN** it reports source and destination counts and supports spot-checking representative layer and object records before cutover

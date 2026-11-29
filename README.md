# GeoLayer Mapper

A feature-rich, layered map application built with React, TypeScript, and Leaflet. This tool allows users to draw, organize, and manage geographic shapes (Points, Circles, Polylines, Polygons) with measurement tools and cloud synchronization.

![App Screenshot](https://via.placeholder.com/800x450?text=GeoLayer+Mapper+Preview)

## Features

*   **Multi-Layer Management**: Organize your data into toggleable layers. Customize layer colors, borders, and opacity.
*   **Drawing Tools**:
    *   📍 **Point**: Drop markers with coordinates.
    *   ⭕ **Circle**: Draw circles with real-time radius measurement.
    *   📏 **Line**: Draw paths and measure distances.
    *   ⬡ **Polygon**: Draw areas and calculate square meters/kilometers.
    *   🖼️ **Map Image**: Upload an image (≤10 MB, any image type) and place it on the map. Drag the move handle to translate it or drag a corner handle to resize it.
*   **Measurement**: Dedicated Ruler tool for measuring path distances without creating objects.
*   **Editing**: Select objects to move them, drag vertices to reshape polygons/lines, and adjust circle radius.
*   **Import/Export**:
    *   Import **KML/KMZ** files (e.g., from Google Earth).
    *   Save and Load full project state via **JSON**.
    *   Imported project objects keep their original download URL and ownership metadata. A user who imports another user's project can display the shared image URL but cannot delete the original owner's Storage file.
*   **Cloud Sync**: Sign in with Google/Supabase to sync your maps across devices (see **Authentication Cutover** below).

## Tech Stack

*   **Frontend**: React 18, TypeScript, Vite
*   **Map Engine**: Leaflet, React-Leaflet
*   **Styling**: Tailwind CSS, Lucide React (Icons)
*   **Backend / Persistence**: Supabase Postgres (workspace data), Supabase Auth (authentication), Supabase Storage (map images)
*   **Utilities**: JSZip (KMZ support), @tmcw/togeojson (KML parsing)
*   **Testing**: Vitest, React Testing Library

## Prerequisites

*   Node.js (v18 or higher)
*   npm
*   A Google account or email/password for Supabase Auth

## Installation

1.  **Clone the repository**:
    ```bash
    git clone https://github.com/yourusername/geo-mapper.git
    cd geo-mapper
    ```

2.  **Install dependencies**:
    ```bash
    npm install
    ```

## Configuration (Supabase)

To use Authentication, data persistence, and Cloud Storage, you must set up a Supabase Project.

1.  Go to the [Supabase Dashboard](https://supabase.com/dashboard).
2.  Create a new project.
3.  **Authentication**: Enable **Google** and **Email** sign-in providers.
    *   Configure Google OAuth client ID and secret from your Google Cloud Console.
    *   Enable **Email** provider in Supabase Auth settings.
4.  **Storage**: Create a **public** bucket named `map-images`; set its file size limit to 10 MB and allowed MIME types to `image/*`. Public URLs are used in saved map objects.
5.  **Database**: Run the SQL migrations found in `supabase/migrations/`. These create the workspace schema, RLS policies, and auth functions.

## Authentication Cutover (Phase 1 & 2)

The app supports a staged cutover from Firebase Auth to Supabase Auth:

### Phase 1 — Data Migration Window

During this phase, the app still uses Firebase for sign-in, but Supabase enforces row-level security using Firebase UIDs from the verified token. The owner's `role: authenticated` custom claim is set on the Firebase user, and Supabase is configured with the Firebase project as a third-party auth provider. This allows the app to migrate workspace data to Supabase Postgres while Firebase Auth remains active.

1.  Configure Supabase with your Firebase project as a third-party auth provider (Project Settings → Third‑Party Auth).
2.  Set the owner's `role: authenticated` claim on their Firebase user via the Firebase Admin SDK.
3.  Run the migration utility (`scripts/migrate-firestore/migrate.mjs export` → `import`) to move workspace data from Firestore to Postgres.
4.  Verify layer/object counts, IDs, and storage references before proceeding.

### Phase 2 — Auth Switch

After the data migration is verified, the app switches to Supabase Auth:

1.  The owner signs in with the same Google email (or completes email/password reset) using Supabase.
2.  An admin utility (`app_private.cutover_owner`) remaps workspace `user_id` values from the Firebase UID to the new Supabase Auth user ID in a single transaction.
3.  Trusted `app_metadata.firebase_uid` is set on the Supabase Auth user, allowing Storage RLS to continue authorizing access to `users/<Firebase UID>/...` paths.
4.  Firebase Auth is removed from the client; the app now uses `supabase.auth.onAuthStateChanged` for session observation.

### Rollback Before Phase 1 Writes Resume

If needed before Postgres writes begin, the client can roll back to Firestore with the source intact. After Postgres writes begin, export or reverse‑copy those writes before reverting; otherwise new workspace edits would be lost.

## Usage

### Running Locally
```bash
npm run dev
```
Open [http://localhost:5173](http://localhost:5173) in your browser.

### Building for Production
```bash
npm run build
```
The output will be in the `dist/` folder.

### Running Tests
```bash
npm run test
```

## How to Use

1.  **Toolbar** (Top Center): Select a tool (Point, Circle, Line, Polygon) to start drawing.
2.  **Layers Sidebar** (Left):
    *   Click "Add Layer" to organize new objects.
    *   Click the **Gear Icon** next to a layer to change its color/style.
    *   Expand a layer to see the list of objects inside.
    *   Click an object in the list to focus it on the map (the zoom level is kept).
3.  **Editing**:
    *   Select the "Select" tool (Cursor icon).
    *   Click any object on the map to select it (the map view stays where it is).
    *   Click **Edit** in the popup to change the Title, Description, or specific properties (like Radius).
    *   Drag the object (or its white vertex handles) to move or reshape it.
4.  **Importing**:
    *   Click "Import KML" in the sidebar to load `.kml` or `.kmz` files.
    *   Preview and adjust the layer style before confirming.

## License

MIT

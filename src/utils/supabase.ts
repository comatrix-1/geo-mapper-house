import { createClient } from '@supabase/supabase-js';

// Supabase is used for database persistence, object storage, and authentication.
const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseKey = import.meta.env.VITE_SUPABASE_KEY;

if (!supabaseUrl || !supabaseKey) {
  throw new Error(
    'Missing Supabase configuration. Set VITE_SUPABASE_URL and VITE_SUPABASE_KEY.',
  );
}

export const supabase = createClient(supabaseUrl, supabaseKey);

export const MAP_IMAGES_BUCKET = 'map-images';

/** Path shape: users/<uid>/mapImages/<objectId>/<fileName> */
export const buildMapImageStoragePath = (
  uid: string,
  objectId: string,
  fileName: string,
): string => `users/${uid}/mapImages/${objectId}/${fileName.replace(/[\\/]/g, '_')}`;

/**
 * Path shape for image attachments on any map object:
 * users/<uid>/objectImages/<objectId>/<imageId>/<fileName>
 * The `imageId` segment prevents collisions when one object holds multiple
 * attachments with the same filename; the filename is sanitized the same way
 * as overlay paths so a `/` in a filename cannot escape the ownership prefix.
 */
export const buildObjectImageStoragePath = (
  uid: string,
  objectId: string,
  imageId: string,
  fileName: string,
): string =>
  `users/${uid}/objectImages/${objectId}/${imageId}/${fileName.replace(/[\\/]/g, '_')}`;

/**
 * Upload a map image to Supabase Storage. Returns the public download URL and
 * the storage path.
 */
export const uploadMapImage = async (
  bucket: string,
  storagePath: string,
  file: File,
): Promise<{ imageUrl: string; storagePath: string }> => {
  const { error } = await supabase.storage.from(bucket).upload(storagePath, file, {
    contentType: file.type,
    upsert: true,
  });

  if (error) {
    throw new Error(`Failed to upload image: ${error.message}`);
  }

  const { data } = supabase.storage.from(bucket).getPublicUrl(storagePath);
  return { imageUrl: data.publicUrl, storagePath };
};

/**
 * Delete a map image from Supabase Storage. Best-effort: a missing file is
 * not an error, because the Firestore object record is the source of truth.
 */
export const deleteMapImage = async (
  bucket: string,
  storagePath: string,
): Promise<void> => {
  const { error } = await supabase.storage.from(bucket).remove([storagePath]);
  if (error && error.message !== 'Object not found') {
    throw new Error(`Failed to delete image: ${error.message}`);
  }
};

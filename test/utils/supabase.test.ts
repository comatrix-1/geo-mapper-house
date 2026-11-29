import { describe, it, expect, vi, beforeEach } from 'vitest';

const storage = vi.hoisted(() => ({
  upload: vi.fn(),
  getPublicUrl: vi.fn(),
  remove: vi.fn(),
}));

vi.mock('@supabase/supabase-js', () => ({
  createClient: vi.fn((_url: string, _key: string, options: { accessToken: () => Promise<string | null> }) => ({
    storage: { from: () => storage },
    // Keep the configured token provider reachable so the test can assert the
    // client is bound to the app's Phase 1 token source.
    __options: options,
  })),
}));

import {
  MAP_IMAGES_BUCKET,
  buildMapImageStoragePath,
  buildObjectImageStoragePath,
  deleteMapImage,
  uploadMapImage,
} from '../../src/utils/supabase';

const pngFile = new File(['x'], 'map.png', { type: 'image/png' });
const storagePath = 'users/u1/mapImages/o1/map.png';

beforeEach(() => {
  vi.clearAllMocks();
  storage.upload.mockResolvedValue({ data: { path: storagePath }, error: null });
  storage.getPublicUrl.mockReturnValue({
    data: { publicUrl: 'https://download.example/image.png' },
    error: null,
  });
  storage.remove.mockResolvedValue({ data: null, error: null });
});

describe('storage paths', () => {
  it('roots map images under the owner and object', () => {
    expect(MAP_IMAGES_BUCKET).toBe('map-images');
    expect(buildMapImageStoragePath('u1', 'o1', 'map.png')).toBe('users/u1/mapImages/o1/map.png');
  });

  it('roots object attachments under the object and attachment id', () => {
    expect(buildObjectImageStoragePath('u1', 'o1', 'i1', 'map.png')).toBe(
      'users/u1/objectImages/o1/i1/map.png',
    );
  });

  it('sanitizes separators so a filename cannot escape the owner prefix', () => {
    expect(buildMapImageStoragePath('u1', 'o1', 'a/b\\c.png')).toBe(
      'users/u1/mapImages/o1/a_b_c.png',
    );
    expect(buildObjectImageStoragePath('u1', 'o1', 'i1', 'a/b photo.png')).toBe(
      'users/u1/objectImages/o1/i1/a_b photo.png',
    );
  });
});

describe('uploadMapImage', () => {
  it('uploads and returns the public URL with its storage path', async () => {
    await expect(uploadMapImage(MAP_IMAGES_BUCKET, storagePath, pngFile)).resolves.toEqual({
      imageUrl: 'https://download.example/image.png',
      storagePath,
    });

    expect(storage.upload).toHaveBeenCalledWith(storagePath, pngFile, {
      contentType: 'image/png',
      upsert: true,
    });
  });

  it('surfaces a denied upload', async () => {
    storage.upload.mockResolvedValue({ data: null, error: { message: 'new row violates row-level security policy' } });

    await expect(uploadMapImage(MAP_IMAGES_BUCKET, storagePath, pngFile)).rejects.toThrow(
      'Failed to upload image: new row violates row-level security policy',
    );
  });
});

describe('deleteMapImage', () => {
  it('removes the referenced object', async () => {
    await deleteMapImage(MAP_IMAGES_BUCKET, storagePath);
    expect(storage.remove).toHaveBeenCalledWith([storagePath]);
  });

  it('treats an already-missing object as success', async () => {
    storage.remove.mockResolvedValue({ data: null, error: { message: 'Object not found' } });

    await expect(deleteMapImage(MAP_IMAGES_BUCKET, storagePath)).resolves.toBeUndefined();
  });

  it('surfaces a denied delete', async () => {
    storage.remove.mockResolvedValue({ data: null, error: { message: 'permission denied' } });

    await expect(deleteMapImage(MAP_IMAGES_BUCKET, storagePath)).rejects.toThrow(
      'Failed to delete image: permission denied',
    );
  });
});

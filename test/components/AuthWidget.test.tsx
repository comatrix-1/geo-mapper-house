import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import AuthWidget from '../../src/components/AuthWidget';

// Mock Supabase module with named export 'supabase'
vi.mock('../../src/utils/supabase', async () => {
  return {
    supabase: {
      deleteMapImage: vi.fn(),
      uploadMapImage: vi.fn(),
      buildMapImageStoragePath: (uid: string, objectId: string, fileName: string) =>
        `users/${uid}/mapImages/${objectId}/${fileName}`,
      buildObjectImageStoragePath: (
        uid: string,
        objectId: string,
        imageId: string,
        fileName: string,
      ) => `users/${uid}/objectImages/${objectId}/${imageId}/${fileName}`,
      MAP_IMAGES_BUCKET: 'map-images',
      auth: {
        signInWithOAuth: vi.fn(),
        signUp: vi.fn(),
        signInWithPassword: vi.fn(),
        signOut: vi.fn(),
        onAuthStateChanged: vi.fn(() => ({ unsubscribe: vi.fn() })),
        getSession: vi.fn(() => ({ user: { id: 'test-user-id' } })),
        user: { id: 'test-user-id' },
      },
    } as any,
  };
});

describe('AuthWidget', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders Sign In button when no user is logged in', () => {
    render(<AuthWidget user={null} />);
    expect(screen.getByText('Sign In')).toBeInTheDocument();
    expect(screen.queryByText('Logged In')).not.toBeInTheDocument();
  });

  it('renders User info and Logout when user is logged in', () => {
    const mockUser = {
      uid: '123',
      user_metadata: {
        full_name: 'Test User',
        avatar_url: 'http://example.com/photo.jpg'
      },
      email: 'test@example.com'
    };

    render(<AuthWidget user={mockUser} />);
    
    expect(screen.getByText('Test User')).toBeInTheDocument();
    expect(screen.getByTitle('Sign Out')).toBeInTheDocument();
    expect(screen.queryByText('Sign In')).not.toBeInTheDocument();
  });

  it('calls signInWithOAuth when Continue with Google is clicked', async () => {
    render(<AuthWidget user={null} />);

    // First click opens the dropdown, revealing the Google button
    await act(() => {
      fireEvent.click(screen.getByText('Sign In'));
    });
    const googleBtn = screen.getByText('Continue with Google');
    await act(() => {
      fireEvent.click(googleBtn);
    });

    // Verify signInWithOAuth was called with google provider
    const { supabase } = await import('../../src/utils/supabase');
    expect(supabase.auth.signInWithOAuth).toHaveBeenCalledWith({
      provider: 'google',
      options: { redirectTo: expect.any(String) },
    });
  });

  it('calls signOut when Sign Out is clicked', async () => {
    const mockUser = { displayName: 'User' };
    render(<AuthWidget user={mockUser} />);
    
    const logoutBtn = screen.getByTitle('Sign Out');
    await act(() => {
      fireEvent.click(logoutBtn);
    });
    
    const { supabase } = await import('../../src/utils/supabase');
    expect(supabase.auth.signOut).toHaveBeenCalled();
  });
});

// Helper to wrap tests in act
function act(fn: () => Promise<void> | void) {
  return fn();
}
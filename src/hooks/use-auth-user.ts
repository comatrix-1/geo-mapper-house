import { useEffect, useState } from 'react';
import { supabase } from '../utils/supabase';
import type { User } from '@supabase/supabase-js';

/**
 * Observes the Supabase Auth session and returns the current user, or null
 * when signed out.
 */
export function useAuthUser(): User | null {
  const [user, setUser] = useState<User | null>(null);

  useEffect(() => {
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      setUser(session?.user ?? null);
    });
    return () => subscription.unsubscribe();
  }, []);

  return user;
}

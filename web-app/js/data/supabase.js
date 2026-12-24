import { SUPABASE_URL, SUPABASE_ANON_KEY } from '../config.js';
import { activeSlot, storageKeyFor } from './accounts.js';

// Loaded lazily and defensively: if the CDN is unreachable the app still
// opens in preview mode instead of showing a blank page.
let clientPromise;

export function getSupabase() {
  if (!clientPromise) {
    // Pinned: a floating "@2" would pick up new releases without a deploy.
    // One storage key per account (see accounts.js); the active one boots.
    // Only set when there is one: an explicit undefined would replace
    // Supabase's default key and sign out the account stored under it.
    const storageKey = storageKeyFor(activeSlot());
    clientPromise = import('https://esm.sh/@supabase/supabase-js@2.119.0')
      .then(({ createClient }) =>
        createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
          auth: { detectSessionInUrl: true, persistSession: true, autoRefreshToken: true, ...(storageKey ? { storageKey } : {}) },
        })
      )
      .catch((error) => {
        console.warn('Supabase client unavailable — cloud sync is off.', error);
        return null;
      });
  }
  return clientPromise;
}

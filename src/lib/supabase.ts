import { createClient, type SupabaseClient } from '@supabase/supabase-js';

// Client-side Supabase helper using ONLY public VITE_ environment variables.
// SUPABASE_SERVICE_ROLE_KEY must never be referenced or bundled on the client.

export interface SupabaseEnvConfig {
  configured: boolean;
  url: string | null;
  hasAnonKey: boolean;
}

export function getSupabaseConfig(): SupabaseEnvConfig {
  const url = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.trim() || null;
  const anonKey = (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined)?.trim() || '';
  return {
    configured: Boolean(url && anonKey),
    url,
    hasAnonKey: Boolean(anonKey),
  };
}

let browserClient: SupabaseClient | null = null;

export function getSupabaseBrowserClient(): SupabaseClient | null {
  const url = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.trim();
  const anonKey = (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined)?.trim();
  if (!url || !anonKey) return null;
  if (!browserClient) {
    browserClient = createClient(url, anonKey, {
      auth: {
        persistSession: false, // Keep auth tokens strictly in JS memory
        autoRefreshToken: true,
      },
    });
  }
  return browserClient;
}

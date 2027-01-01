import { createClient, type SupabaseClient } from '@supabase/supabase-js';

// Server-side Supabase client helper.
// SUPABASE_SERVICE_ROLE_KEY stays strictly inside the Node.js runtime.

function cleanEnv(value: string | undefined): string {
  if (!value) return '';
  return value.trim().replace(/^["']|["']$/g, '').trim();
}

export function getSupabaseUrl(): string | null {
  const raw = cleanEnv(process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL);
  if (!raw) return null;
  return raw.replace(/\/+$/, '');
}

export function getSupabaseAnonKey(): string | null {
  const key = cleanEnv(process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY);
  return key.length > 0 ? key : null;
}

export function getSupabaseServiceKey(): string | null {
  const key = cleanEnv(process.env.SUPABASE_SERVICE_ROLE_KEY);
  return key.length > 0 ? key : null;
}

export function isSupabaseServerConfigured(): boolean {
  return Boolean(
    getSupabaseUrl() &&
      getSupabaseServiceKey() &&
      getSupabaseAnonKey()
  );
}

export function getSupabaseConfigIssue(): string | null {
  const url = getSupabaseUrl();
  const anon = getSupabaseAnonKey();
  const service = getSupabaseServiceKey();
  if (!url && !anon && !service) return null;
  if (!url) return 'VITE_SUPABASE_URL is missing in Settings → Secrets.';
  if (!/^https:\/\/[^/\s]+/i.test(url)) {
    return 'VITE_SUPABASE_URL must start with https:// (for example: https://<project-ref>.supabase.co).';
  }
  if (/supabase\.com\/dashboard/i.test(url)) {
    return 'VITE_SUPABASE_URL is set to the Supabase Dashboard URL. Copy the Project API URL (https://<project-ref>.supabase.co) from Project Settings → API instead.';
  }
  if (!anon) return 'VITE_SUPABASE_ANON_KEY is missing in Settings → Secrets.';
  if (!service) return 'SUPABASE_SERVICE_ROLE_KEY is missing in Settings → Secrets.';
  if (service === anon) {
    return 'SUPABASE_SERVICE_ROLE_KEY matches VITE_SUPABASE_ANON_KEY. Use the secret service_role key from Supabase Project Settings → API Keys for SUPABASE_SERVICE_ROLE_KEY.';
  }
  if (/^postgres(ql)?:\/\//i.test(service) || /^postgres(ql)?:\/\//i.test(anon)) {
    return 'A PostgreSQL connection string was entered instead of the Supabase API key. Copy the API keys from Project Settings → API.';
  }
  return null;
}

let cachedAdminClient: SupabaseClient | null = null;
let cachedAdminUrl: string | null = null;

export function getSupabaseAdmin(): SupabaseClient {
  const url = getSupabaseUrl();
  const serviceKey = getSupabaseServiceKey();
  if (!url || !serviceKey) {
    throw new Error('Supabase server credentials are not configured.');
  }
  if (!cachedAdminClient || cachedAdminUrl !== url) {
    cachedAdminClient = createClient(url, serviceKey, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
      },
    });
    cachedAdminUrl = url;
  }
  return cachedAdminClient;
}

// Fresh auth client for signInWithPassword so we never mutate the admin client's auth state.
export function createSupabaseAuthClient(): SupabaseClient {
  const url = getSupabaseUrl();
  const anonKey = getSupabaseAnonKey();
  if (!url || !anonKey) {
    throw new Error('Supabase auth credentials are not configured.');
  }
  return createClient(url, anonKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });
}

export async function verifySupabaseJwt(token: string): Promise<{ userId: string; email: string } | null> {
  if (!isSupabaseServerConfigured()) return null;
  try {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin.auth.getUser(token);
    if (error || !data?.user) return null;
    return { userId: data.user.id, email: data.user.email ?? '' };
  } catch {
    return null;
  }
}

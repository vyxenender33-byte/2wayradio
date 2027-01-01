-- =============================================================================
-- SIMONE 2WAY RADIO — ALL-IN-ONE SUPABASE POSTGRESQL SETUP
-- One Team. One Channel. Instant Communication.
--
-- HOW TO RUN:
--   1. Open your Supabase Project → SQL Editor → New Query.
--   2. Paste this ENTIRE script and click "Run".
--   3. Safe to re-run (idempotent enums, tables, indexes, triggers, policies,
--      realtime publication, and starter seed data).
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- -----------------------------------------------------------------------------
-- 1. ENUMS
-- -----------------------------------------------------------------------------
DO $$ BEGIN
  CREATE TYPE public.app_role AS ENUM ('super_admin', 'site_admin', 'supervisor', 'worker');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE public.account_status AS ENUM ('pending', 'approved', 'suspended', 'revoked', 'deactivated');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE public.channel_type AS ENUM ('general', 'engineering', 'safety', 'security', 'logistics', 'emergency', 'private');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE public.channel_status AS ENUM ('active', 'muted', 'archived');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE public.device_platform AS ENUM ('web', 'android', 'ios', 'rf_handset', 'rf_gateway');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE public.device_status AS ENUM ('active', 'revoked', 'lost');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE public.ptt_event_type AS ENUM (
    'floor_requested',
    'floor_granted',
    'floor_denied_busy',
    'floor_released',
    'floor_timeout',
    'connection_lost',
    'emergency_preempt'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE public.emergency_status AS ENUM ('active', 'acknowledged', 'resolved');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE public.gateway_protocol AS ENUM ('dmr_tier2', 'dmr_tier3', 'p25', 'tetra', 'lora_mesh', 'analog_roip');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE public.gateway_status AS ENUM ('unconfigured', 'offline', 'online', 'degraded');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- -----------------------------------------------------------------------------
-- 2. UPDATED_AT TRIGGER FUNCTION
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

-- -----------------------------------------------------------------------------
-- 3. TABLES (13 Core Entities)
-- -----------------------------------------------------------------------------

-- 1. organizations
CREATE TABLE IF NOT EXISTS public.organizations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL CHECK (char_length(trim(name)) BETWEEN 2 AND 120),
  slug TEXT NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9-]+$'),
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 2. sites
CREATE TABLE IF NOT EXISTS public.sites (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (char_length(trim(name)) BETWEEN 2 AND 120),
  code TEXT NOT NULL CHECK (char_length(trim(code)) BETWEEN 2 AND 24),
  location TEXT,
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (organization_id, code)
);
CREATE INDEX IF NOT EXISTS idx_sites_org ON public.sites(organization_id);

-- 3. roles
CREATE TABLE IF NOT EXISTS public.roles (
  key public.app_role PRIMARY KEY,
  display_name TEXT NOT NULL,
  description TEXT NOT NULL,
  rank INTEGER NOT NULL UNIQUE CHECK (rank BETWEEN 1 AND 100),
  permissions JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 4. profiles (linked to Supabase auth.users)
CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  organization_id UUID REFERENCES public.organizations(id) ON DELETE SET NULL,
  primary_site_id UUID REFERENCES public.sites(id) ON DELETE SET NULL,
  email TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL CHECK (char_length(trim(full_name)) BETWEEN 2 AND 120),
  employee_id TEXT NOT NULL CHECK (char_length(trim(employee_id)) BETWEEN 2 AND 40),
  phone TEXT,
  company_name TEXT NOT NULL DEFAULT 'External Contractor',
  role_key public.app_role NOT NULL DEFAULT 'worker' REFERENCES public.roles(key),
  status public.account_status NOT NULL DEFAULT 'pending',
  approved_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  approved_at TIMESTAMPTZ,
  suspended_reason TEXT,
  last_seen_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (organization_id, employee_id)
);
CREATE INDEX IF NOT EXISTS idx_profiles_org_status ON public.profiles(organization_id, status);
CREATE INDEX IF NOT EXISTS idx_profiles_site ON public.profiles(primary_site_id);
CREATE INDEX IF NOT EXISTS idx_profiles_role ON public.profiles(role_key);

-- 5. memberships (explicit org/site role assignments)
CREATE TABLE IF NOT EXISTS public.memberships (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  site_id UUID NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
  role_key public.app_role NOT NULL REFERENCES public.roles(key),
  is_primary BOOLEAN NOT NULL DEFAULT false,
  granted_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (profile_id, site_id)
);
CREATE INDEX IF NOT EXISTS idx_memberships_profile ON public.memberships(profile_id);
CREATE INDEX IF NOT EXISTS idx_memberships_site ON public.memberships(site_id);

-- 6. channels
CREATE TABLE IF NOT EXISTS public.channels (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  site_id UUID NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (char_length(trim(name)) BETWEEN 2 AND 80),
  code TEXT NOT NULL CHECK (char_length(trim(code)) BETWEEN 2 AND 24),
  description TEXT NOT NULL DEFAULT '',
  channel_type public.channel_type NOT NULL DEFAULT 'general',
  status public.channel_status NOT NULL DEFAULT 'active',
  livekit_room_name TEXT NOT NULL UNIQUE,
  max_transmission_seconds INTEGER NOT NULL DEFAULT 45 CHECK (max_transmission_seconds BETWEEN 5 AND 180),
  rf_mapped_frequency TEXT,
  created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (organization_id, code)
);
CREATE INDEX IF NOT EXISTS idx_channels_site_status ON public.channels(site_id, status);
CREATE INDEX IF NOT EXISTS idx_channels_type ON public.channels(channel_type);

-- 7. channel_members
CREATE TABLE IF NOT EXISTS public.channel_members (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  channel_id UUID NOT NULL REFERENCES public.channels(id) ON DELETE CASCADE,
  profile_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  can_publish BOOLEAN NOT NULL DEFAULT true,
  can_subscribe BOOLEAN NOT NULL DEFAULT true,
  assigned_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (channel_id, profile_id)
);
CREATE INDEX IF NOT EXISTS idx_channel_members_channel ON public.channel_members(channel_id);
CREATE INDEX IF NOT EXISTS idx_channel_members_profile ON public.channel_members(profile_id);

-- 8. devices
CREATE TABLE IF NOT EXISTS public.devices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  profile_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  site_id UUID REFERENCES public.sites(id) ON DELETE SET NULL,
  label TEXT NOT NULL CHECK (char_length(trim(label)) BETWEEN 2 AND 100),
  platform public.device_platform NOT NULL,
  hardware_identifier TEXT NOT NULL UNIQUE,
  status public.device_status NOT NULL DEFAULT 'active',
  firmware_version TEXT,
  last_active_at TIMESTAMPTZ,
  registered_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  revoked_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_devices_profile ON public.devices(profile_id);
CREATE INDEX IF NOT EXISTS idx_devices_status ON public.devices(status);

-- 9. ptt_sessions (authoritative floor lock per channel; NO audio blobs)
CREATE TABLE IF NOT EXISTS public.ptt_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  channel_id UUID NOT NULL REFERENCES public.channels(id) ON DELETE CASCADE,
  speaker_profile_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  device_id UUID REFERENCES public.devices(id) ON DELETE SET NULL,
  transport TEXT NOT NULL CHECK (transport IN ('livekit_webrtc', 'rf_gateway', 'signaling_only')),
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  lease_expires_at TIMESTAMPTZ NOT NULL,
  ended_at TIMESTAMPTZ,
  end_reason TEXT,
  duration_ms INTEGER
);
-- Enforces at most ONE active speaker per channel
CREATE UNIQUE INDEX IF NOT EXISTS idx_ptt_one_active_speaker_per_channel
  ON public.ptt_sessions(channel_id)
  WHERE ended_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_ptt_sessions_channel_started
  ON public.ptt_sessions(channel_id, started_at DESC);

-- 10. ptt_events (transmission metadata log; NO audio blobs)
CREATE TABLE IF NOT EXISTS public.ptt_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id UUID REFERENCES public.ptt_sessions(id) ON DELETE SET NULL,
  channel_id UUID NOT NULL REFERENCES public.channels(id) ON DELETE CASCADE,
  actor_profile_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  event_type public.ptt_event_type NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ptt_events_channel_created
  ON public.ptt_events(channel_id, created_at DESC);

-- 11. emergency_alerts
CREATE TABLE IF NOT EXISTS public.emergency_alerts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  site_id UUID NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
  channel_id UUID REFERENCES public.channels(id) ON DELETE SET NULL,
  sender_profile_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  message TEXT NOT NULL CHECK (char_length(trim(message)) BETWEEN 3 AND 500),
  location_note TEXT,
  status public.emergency_status NOT NULL DEFAULT 'active',
  acknowledged_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  acknowledged_at TIMESTAMPTZ,
  resolved_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  resolved_at TIMESTAMPTZ,
  resolution_note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_emergency_org_status
  ON public.emergency_alerts(organization_id, status, created_at DESC);

-- 12. audit_logs (append-only security trail)
CREATE TABLE IF NOT EXISTS public.audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  site_id UUID REFERENCES public.sites(id) ON DELETE SET NULL,
  actor_profile_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  actor_email TEXT,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  ip_address INET,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_audit_logs_org_created
  ON public.audit_logs(organization_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_action
  ON public.audit_logs(action);

-- 13. radio_gateways (future physical RF radio bridge registry)
CREATE TABLE IF NOT EXISTS public.radio_gateways (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  site_id UUID NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (char_length(trim(name)) BETWEEN 2 AND 100),
  protocol public.gateway_protocol NOT NULL,
  vendor_model TEXT,
  endpoint_uri TEXT,
  mapped_channel_id UUID REFERENCES public.channels(id) ON DELETE SET NULL,
  rf_frequency_label TEXT,
  hardware_integrated BOOLEAN NOT NULL DEFAULT false,
  status public.gateway_status NOT NULL DEFAULT 'unconfigured',
  capabilities JSONB NOT NULL DEFAULT '{"ptt": false, "audioBridge": false, "telemetry": false}'::jsonb,
  last_heartbeat_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_radio_gateways_site ON public.radio_gateways(site_id);

-- -----------------------------------------------------------------------------
-- 4. UPDATED_AT TRIGGERS
-- -----------------------------------------------------------------------------
DROP TRIGGER IF EXISTS trg_orgs_updated_at ON public.organizations;
CREATE TRIGGER trg_orgs_updated_at BEFORE UPDATE ON public.organizations
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_sites_updated_at ON public.sites;
CREATE TRIGGER trg_sites_updated_at BEFORE UPDATE ON public.sites
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_profiles_updated_at ON public.profiles;
CREATE TRIGGER trg_profiles_updated_at BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_channels_updated_at ON public.channels;
CREATE TRIGGER trg_channels_updated_at BEFORE UPDATE ON public.channels
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_devices_updated_at ON public.devices;
CREATE TRIGGER trg_devices_updated_at BEFORE UPDATE ON public.devices
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_emergencies_updated_at ON public.emergency_alerts;
CREATE TRIGGER trg_emergencies_updated_at BEFORE UPDATE ON public.emergency_alerts
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_gateways_updated_at ON public.radio_gateways;
CREATE TRIGGER trg_gateways_updated_at BEFORE UPDATE ON public.radio_gateways
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- -----------------------------------------------------------------------------
-- 5. SECURITY-DEFINER HELPER FUNCTIONS (prevent recursive RLS)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.current_profile_role()
RETURNS public.app_role LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT role_key FROM public.profiles WHERE id = auth.uid();
$$;

CREATE OR REPLACE FUNCTION public.current_profile_status()
RETURNS public.account_status LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT status FROM public.profiles WHERE id = auth.uid();
$$;

CREATE OR REPLACE FUNCTION public.current_profile_org()
RETURNS UUID LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT organization_id FROM public.profiles WHERE id = auth.uid();
$$;

CREATE OR REPLACE FUNCTION public.is_approved_user()
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(public.current_profile_status() = 'approved', false);
$$;

CREATE OR REPLACE FUNCTION public.is_super_admin()
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(
    public.current_profile_status() = 'approved' AND public.current_profile_role() = 'super_admin',
    false
  );
$$;

CREATE OR REPLACE FUNCTION public.is_site_admin_for(target_site_id UUID)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT public.is_super_admin() OR EXISTS (
    SELECT 1 FROM public.memberships m
    WHERE m.profile_id = auth.uid()
      AND m.site_id = target_site_id
      AND m.role_key = 'site_admin'
      AND public.is_approved_user()
  );
$$;

CREATE OR REPLACE FUNCTION public.is_channel_member(target_channel_id UUID)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.channel_members cm
    WHERE cm.channel_id = target_channel_id
      AND cm.profile_id = auth.uid()
  );
$$;

-- Hard block against self-privilege escalation
CREATE OR REPLACE FUNCTION public.prevent_self_privilege_escalation()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NOT NULL AND auth.uid() = OLD.id AND NOT public.is_super_admin() THEN
    IF NEW.role_key IS DISTINCT FROM OLD.role_key
       OR NEW.status IS DISTINCT FROM OLD.status
       OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
       OR NEW.approved_by IS DISTINCT FROM OLD.approved_by
       OR NEW.approved_at IS DISTINCT FROM OLD.approved_at THEN
      RAISE EXCEPTION 'Forbidden: users cannot modify their own role, approval status, or organization.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_self_escalation ON public.profiles;
CREATE TRIGGER trg_prevent_self_escalation
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.prevent_self_privilege_escalation();

-- -----------------------------------------------------------------------------
-- 6. ENABLE ROW LEVEL SECURITY ON ALL 13 TABLES
-- -----------------------------------------------------------------------------
ALTER TABLE public.organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sites ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.channels ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.channel_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ptt_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ptt_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.emergency_alerts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.radio_gateways ENABLE ROW LEVEL SECURITY;

-- -----------------------------------------------------------------------------
-- 7. ROW LEVEL SECURITY POLICIES (Idempotent Drop + Create)
-- -----------------------------------------------------------------------------

-- roles
DROP POLICY IF EXISTS roles_read ON public.roles;
CREATE POLICY roles_read ON public.roles
  FOR SELECT TO authenticated USING (true);

-- organizations
DROP POLICY IF EXISTS orgs_read_own ON public.organizations;
CREATE POLICY orgs_read_own ON public.organizations
  FOR SELECT TO authenticated
  USING (id = public.current_profile_org() OR public.is_super_admin());

DROP POLICY IF EXISTS orgs_manage_super ON public.organizations;
CREATE POLICY orgs_manage_super ON public.organizations
  FOR ALL TO authenticated
  USING (public.is_super_admin())
  WITH CHECK (public.is_super_admin());

-- sites (authenticated users in org + anon can read active site names for registration dropdown)
DROP POLICY IF EXISTS sites_read_org ON public.sites;
CREATE POLICY sites_read_org ON public.sites
  FOR SELECT TO authenticated
  USING (organization_id = public.current_profile_org() OR public.is_super_admin() OR active = true);

DROP POLICY IF EXISTS sites_manage_super ON public.sites;
CREATE POLICY sites_manage_super ON public.sites
  FOR ALL TO authenticated
  USING (public.is_super_admin())
  WITH CHECK (public.is_super_admin());

-- profiles
DROP POLICY IF EXISTS profiles_read_self_or_admin ON public.profiles;
CREATE POLICY profiles_read_self_or_admin ON public.profiles
  FOR SELECT TO authenticated
  USING (
    id = auth.uid()
    OR public.is_super_admin()
    OR (
      public.is_approved_user()
      AND organization_id = public.current_profile_org()
      AND public.current_profile_role() IN ('site_admin', 'supervisor')
    )
  );

DROP POLICY IF EXISTS profiles_insert_self_pending ON public.profiles;
CREATE POLICY profiles_insert_self_pending ON public.profiles
  FOR INSERT TO authenticated
  WITH CHECK (
    id = auth.uid()
    AND role_key = 'worker'
    AND status = 'pending'
    AND approved_by IS NULL
    AND approved_at IS NULL
  );

DROP POLICY IF EXISTS profiles_update_self_or_admin ON public.profiles;
CREATE POLICY profiles_update_self_or_admin ON public.profiles
  FOR UPDATE TO authenticated
  USING (
    id = auth.uid()
    OR public.is_super_admin()
    OR (primary_site_id IS NOT NULL AND public.is_site_admin_for(primary_site_id))
  )
  WITH CHECK (
    id = auth.uid()
    OR public.is_super_admin()
    OR (
      primary_site_id IS NOT NULL
      AND public.is_site_admin_for(primary_site_id)
      AND role_key <> 'super_admin'
    )
  );

-- memberships
DROP POLICY IF EXISTS memberships_read_self_or_admin ON public.memberships;
CREATE POLICY memberships_read_self_or_admin ON public.memberships
  FOR SELECT TO authenticated
  USING (
    profile_id = auth.uid()
    OR public.is_super_admin()
    OR public.is_site_admin_for(site_id)
  );

DROP POLICY IF EXISTS memberships_manage_admin ON public.memberships;
CREATE POLICY memberships_manage_admin ON public.memberships
  FOR ALL TO authenticated
  USING (public.is_super_admin() OR public.is_site_admin_for(site_id))
  WITH CHECK (
    public.is_super_admin()
    OR (public.is_site_admin_for(site_id) AND role_key <> 'super_admin')
  );

-- channels
DROP POLICY IF EXISTS channels_read_authorized ON public.channels;
CREATE POLICY channels_read_authorized ON public.channels
  FOR SELECT TO authenticated
  USING (
    public.is_approved_user() AND (
      public.is_super_admin()
      OR public.is_site_admin_for(site_id)
      OR public.is_channel_member(id)
    )
  );

DROP POLICY IF EXISTS channels_manage_admin ON public.channels;
CREATE POLICY channels_manage_admin ON public.channels
  FOR ALL TO authenticated
  USING (public.is_super_admin() OR public.is_site_admin_for(site_id))
  WITH CHECK (public.is_super_admin() OR public.is_site_admin_for(site_id));

-- channel_members (uses SECURITY DEFINER helper to avoid recursive RLS)
DROP POLICY IF EXISTS channel_members_read_authorized ON public.channel_members;
CREATE POLICY channel_members_read_authorized ON public.channel_members
  FOR SELECT TO authenticated
  USING (
    public.is_approved_user() AND (
      profile_id = auth.uid()
      OR public.is_channel_member(channel_id)
      OR EXISTS (
        SELECT 1 FROM public.channels c
        WHERE c.id = channel_members.channel_id
          AND (public.is_super_admin() OR public.is_site_admin_for(c.site_id))
      )
    )
  );

DROP POLICY IF EXISTS channel_members_manage_admin ON public.channel_members;
CREATE POLICY channel_members_manage_admin ON public.channel_members
  FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.channels c
      WHERE c.id = channel_members.channel_id
        AND (public.is_super_admin() OR public.is_site_admin_for(c.site_id))
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.channels c
      WHERE c.id = channel_members.channel_id
        AND (public.is_super_admin() OR public.is_site_admin_for(c.site_id))
    )
  );

-- devices
DROP POLICY IF EXISTS devices_read_own_or_admin ON public.devices;
CREATE POLICY devices_read_own_or_admin ON public.devices
  FOR SELECT TO authenticated
  USING (
    profile_id = auth.uid()
    OR public.is_super_admin()
    OR (site_id IS NOT NULL AND public.is_site_admin_for(site_id))
  );

DROP POLICY IF EXISTS devices_manage_admin ON public.devices;
CREATE POLICY devices_manage_admin ON public.devices
  FOR ALL TO authenticated
  USING (public.is_super_admin() OR (site_id IS NOT NULL AND public.is_site_admin_for(site_id)))
  WITH CHECK (public.is_super_admin() OR (site_id IS NOT NULL AND public.is_site_admin_for(site_id)));

-- ptt_sessions (read by approved channel members; writes strictly server/service_role)
DROP POLICY IF EXISTS ptt_sessions_read_channel_member ON public.ptt_sessions;
CREATE POLICY ptt_sessions_read_channel_member ON public.ptt_sessions
  FOR SELECT TO authenticated
  USING (
    public.is_approved_user() AND (
      public.is_super_admin()
      OR public.is_channel_member(channel_id)
    )
  );

-- ptt_events (read by approved channel members or site admins; writes strictly server-side)
DROP POLICY IF EXISTS ptt_events_read_authorized ON public.ptt_events;
CREATE POLICY ptt_events_read_authorized ON public.ptt_events
  FOR SELECT TO authenticated
  USING (
    public.is_approved_user() AND (
      public.is_super_admin()
      OR public.is_channel_member(channel_id)
      OR EXISTS (
        SELECT 1 FROM public.channels c
        WHERE c.id = ptt_events.channel_id AND public.is_site_admin_for(c.site_id)
      )
    )
  );

-- emergency_alerts
DROP POLICY IF EXISTS emergencies_read_org_approved ON public.emergency_alerts;
CREATE POLICY emergencies_read_org_approved ON public.emergency_alerts
  FOR SELECT TO authenticated
  USING (
    public.is_approved_user() AND (
      public.is_super_admin()
      OR public.is_site_admin_for(site_id)
      OR sender_profile_id = auth.uid()
      OR (organization_id = public.current_profile_org() AND public.current_profile_role() = 'supervisor')
    )
  );

DROP POLICY IF EXISTS emergencies_insert_approved ON public.emergency_alerts;
CREATE POLICY emergencies_insert_approved ON public.emergency_alerts
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_approved_user()
    AND sender_profile_id = auth.uid()
    AND organization_id = public.current_profile_org()
  );

DROP POLICY IF EXISTS emergencies_resolve_admin ON public.emergency_alerts;
CREATE POLICY emergencies_resolve_admin ON public.emergency_alerts
  FOR UPDATE TO authenticated
  USING (public.is_super_admin() OR public.is_site_admin_for(site_id))
  WITH CHECK (public.is_super_admin() OR public.is_site_admin_for(site_id));

-- audit_logs (strictly Super Admin & Site Admin scoped by site — NO worker access)
DROP POLICY IF EXISTS audit_logs_read_admin_only ON public.audit_logs;
CREATE POLICY audit_logs_read_admin_only ON public.audit_logs
  FOR SELECT TO authenticated
  USING (
    public.is_super_admin()
    OR (site_id IS NOT NULL AND public.is_site_admin_for(site_id))
  );

-- radio_gateways
DROP POLICY IF EXISTS radio_gateways_read_approved ON public.radio_gateways;
CREATE POLICY radio_gateways_read_approved ON public.radio_gateways
  FOR SELECT TO authenticated
  USING (
    public.is_approved_user()
    AND (
      public.is_super_admin()
      OR public.is_site_admin_for(site_id)
      OR organization_id = public.current_profile_org()
    )
  );

DROP POLICY IF EXISTS radio_gateways_manage_admin ON public.radio_gateways;
CREATE POLICY radio_gateways_manage_admin ON public.radio_gateways
  FOR ALL TO authenticated
  USING (public.is_super_admin() OR public.is_site_admin_for(site_id))
  WITH CHECK (public.is_super_admin() OR public.is_site_admin_for(site_id));

-- -----------------------------------------------------------------------------
-- 8. SUPABASE REALTIME PUBLICATION (Non-audio live events)
-- -----------------------------------------------------------------------------
DO $$ BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.ptt_sessions;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.emergency_alerts;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.channels;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- -----------------------------------------------------------------------------
-- 8.5. SCHEMA & TABLE GRANTS (Prevents "permission denied for table ...")
-- Note: Row Level Security (RLS) still strictly governs authenticated & anon.
-- -----------------------------------------------------------------------------
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO service_role;
GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO service_role;
GRANT ALL PRIVILEGES ON ALL FUNCTIONS IN SCHEMA public TO service_role;

GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO authenticated;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO authenticated;

ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO authenticated;

-- -----------------------------------------------------------------------------
-- 9. SEED REFERENCE ROLES, STARTER ORGANIZATION, SITES & CHANNELS
-- -----------------------------------------------------------------------------
INSERT INTO public.roles (key, display_name, description, rank, permissions)
VALUES
  (
    'super_admin',
    'Super Admin',
    'Full organization-wide administration across all sites, personnel, channels, devices, RF gateways, and audit records.',
    100,
    '["org:manage","sites:manage","users:approve","users:role","channels:manage","devices:manage","gateways:manage","emergencies:resolve","audit:read","ptt:transmit","ptt:preempt"]'::jsonb
  ),
  (
    'site_admin',
    'Site Admin',
    'Manages assigned construction sites, site personnel approvals, channels, devices, and site-scoped audit logs.',
    75,
    '["users:approve","channels:manage","devices:manage","emergencies:resolve","audit:read_site","ptt:transmit"]'::jsonb
  ),
  (
    'supervisor',
    'Supervisor',
    'Coordinates assigned site teams, monitors emergency alerts, and communicates across approved operational channels.',
    50,
    '["emergencies:acknowledge","ptt:transmit","team:view"]'::jsonb
  ),
  (
    'worker',
    'Worker',
    'Accesses only approved assigned radio channels for push-to-talk communication and emergency alerts.',
    10,
    '["ptt:transmit_assigned","emergency:send"]'::jsonb
  )
ON CONFLICT (key) DO UPDATE SET
  display_name = EXCLUDED.display_name,
  description = EXCLUDED.description,
  rank = EXCLUDED.rank,
  permissions = EXCLUDED.permissions;

-- Starter Organization
INSERT INTO public.organizations (name, slug)
VALUES ('Simone Construction Group', 'simone-construction')
ON CONFLICT (slug) DO NOTHING;

-- Starter Construction Sites
INSERT INTO public.sites (organization_id, name, code, location)
SELECT o.id, v.name, v.code, v.location
FROM public.organizations o
CROSS JOIN (
  VALUES
    ('North Tower Alpha', 'NTA', 'Downtown Commercial District'),
    ('Harbor Bridge Span', 'HBS', 'West Harbor Crossing'),
    ('East Logistics Yard', 'ELY', 'Industrial Corridor Gate B')
) AS v(name, code, location)
WHERE o.slug = 'simone-construction'
ON CONFLICT (organization_id, code) DO NOTHING;

-- Starter Channels
INSERT INTO public.channels (
  organization_id, site_id, name, code, description,
  channel_type, status, livekit_room_name, max_transmission_seconds
)
SELECT
  o.id,
  s.id,
  v.name,
  v.code,
  v.description,
  v.channel_type::public.channel_type,
  'active'::public.channel_status,
  v.room_name,
  v.max_sec
FROM public.organizations o
JOIN public.sites s ON s.organization_id = o.id
JOIN (
  VALUES
    ('NTA', 'CH 01 — Site General', 'GEN-01', 'Primary daily coordination channel for North Tower Alpha crews.', 'general', 'simone_org_001_gen_01', 45),
    ('NTA', 'CH 02 — Structural Engineering', 'ENG-02', 'Tower crane lifts, steel erection tolerances, and structural sign-offs.', 'engineering', 'simone_org_001_eng_02', 60),
    ('HBS', 'CH 03 — HSE Safety Watch', 'HSE-03', 'Safety officers, hazard clearances, confined space, and wind monitoring.', 'safety', 'simone_org_001_hse_03', 45),
    ('ELY', 'CH 04 — Logistics & Rigging', 'LOG-04', 'Concrete pours, gate dispatch, flatbed staging, and laydown yard routing.', 'logistics', 'simone_org_001_log_04', 45),
    ('NTA', 'CH 99 — Emergency Priority', 'EMG-99', 'High-priority emergency broadcast channel across site leadership.', 'emergency', 'simone_org_001_emg_99', 90)
) AS v(site_code, name, code, description, channel_type, room_name, max_sec)
  ON v.site_code = s.code
WHERE o.slug = 'simone-construction'
ON CONFLICT (organization_id, code) DO NOTHING;

-- Starter RF Gateway Blueprints (unconfigured hardware adapters — no fake RF)
INSERT INTO public.radio_gateways (
  organization_id, site_id, name, protocol, vendor_model,
  mapped_channel_id, rf_frequency_label, hardware_integrated, status
)
SELECT
  o.id,
  s.id,
  v.name,
  v.protocol::public.gateway_protocol,
  v.vendor_model,
  c.id,
  v.freq_label,
  false,
  'unconfigured'::public.gateway_status
FROM public.organizations o
JOIN public.sites s ON s.organization_id = o.id
JOIN (
  VALUES
    ('NTA', 'North Tower DMR Repeater Bridge', 'dmr_tier2', 'Pending compatible DMR Tier II IP gateway hardware', 'GEN-01', 'TBD (Licensed UHF/VHF)'),
    ('HBS', 'Harbor Span RoIP Trunk Adapter', 'analog_roip', 'Pending physical RoIP interface unit', 'HSE-03', 'TBD (Licensed Site Band)')
) AS v(site_code, name, protocol, vendor_model, channel_code, freq_label)
  ON v.site_code = s.code
LEFT JOIN public.channels c
  ON c.organization_id = o.id AND c.code = v.channel_code
WHERE o.slug = 'simone-construction'
  AND NOT EXISTS (
    SELECT 1 FROM public.radio_gateways rg
    WHERE rg.organization_id = o.id AND rg.name = v.name
  );

-- -----------------------------------------------------------------------------
-- 10. OPTIONAL: PROMOTE YOUR FIRST SUPER ADMIN AFTER SIGNING UP IN SUPABASE AUTH
-- Uncomment and replace 'your-admin@company.com' AFTER creating the user in
-- Authentication → Users.
-- -----------------------------------------------------------------------------
/*
INSERT INTO public.profiles (
  id, organization_id, primary_site_id, email, full_name, employee_id,
  company_name, role_key, status, approved_at
)
SELECT
  u.id,
  o.id,
  s.id,
  u.email,
  'System Super Admin',
  'ADM-001',
  o.name,
  'super_admin'::public.app_role,
  'approved'::public.account_status,
  now()
FROM auth.users u
JOIN public.organizations o ON o.slug = 'simone-construction'
JOIN public.sites s ON s.organization_id = o.id AND s.code = 'NTA'
WHERE lower(u.email) = lower('your-admin@company.com')
ON CONFLICT (id) DO UPDATE SET
  role_key = 'super_admin'::public.app_role,
  status = 'approved'::public.account_status,
  approved_at = now();
*/

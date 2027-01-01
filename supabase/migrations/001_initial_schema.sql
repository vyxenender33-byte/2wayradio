-- =============================================================================
-- SIMONE 2WAY RADIO — Supabase PostgreSQL Initial Schema
-- Tables: organizations, sites, roles, profiles, memberships, channels,
--         channel_members, devices, ptt_sessions, ptt_events,
--         emergency_alerts, audit_logs, radio_gateways
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- Enums
CREATE TYPE public.app_role AS ENUM (
  'super_admin',
  'site_admin',
  'supervisor',
  'worker'
);

CREATE TYPE public.account_status AS ENUM (
  'pending',
  'approved',
  'suspended',
  'revoked',
  'deactivated'
);

CREATE TYPE public.channel_type AS ENUM (
  'general',
  'engineering',
  'safety',
  'security',
  'logistics',
  'emergency',
  'private'
);

CREATE TYPE public.channel_status AS ENUM (
  'active',
  'muted',
  'archived'
);

CREATE TYPE public.device_platform AS ENUM (
  'web',
  'android',
  'ios',
  'rf_handset',
  'rf_gateway'
);

CREATE TYPE public.device_status AS ENUM (
  'active',
  'revoked',
  'lost'
);

CREATE TYPE public.ptt_event_type AS ENUM (
  'floor_requested',
  'floor_granted',
  'floor_denied_busy',
  'floor_released',
  'floor_timeout',
  'connection_lost',
  'emergency_preempt'
);

CREATE TYPE public.emergency_status AS ENUM (
  'active',
  'acknowledged',
  'resolved'
);

CREATE TYPE public.gateway_protocol AS ENUM (
  'dmr_tier2',
  'dmr_tier3',
  'p25',
  'tetra',
  'lora_mesh',
  'analog_roip'
);

CREATE TYPE public.gateway_status AS ENUM (
  'unconfigured',
  'offline',
  'online',
  'degraded'
);

-- Helper trigger for updated_at
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

-- 1. organizations
CREATE TABLE public.organizations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL CHECK (char_length(trim(name)) BETWEEN 2 AND 120),
  slug TEXT NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9-]+$'),
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 2. sites
CREATE TABLE public.sites (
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

CREATE INDEX idx_sites_org ON public.sites(organization_id);

-- 3. roles
CREATE TABLE public.roles (
  key public.app_role PRIMARY KEY,
  display_name TEXT NOT NULL,
  description TEXT NOT NULL,
  rank INTEGER NOT NULL UNIQUE CHECK (rank BETWEEN 1 AND 100),
  permissions JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 4. profiles (linked to auth.users)
CREATE TABLE public.profiles (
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

CREATE INDEX idx_profiles_org_status ON public.profiles(organization_id, status);
CREATE INDEX idx_profiles_site ON public.profiles(primary_site_id);
CREATE INDEX idx_profiles_role ON public.profiles(role_key);

-- 5. memberships (explicit org/site assignments)
CREATE TABLE public.memberships (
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

CREATE INDEX idx_memberships_profile ON public.memberships(profile_id);
CREATE INDEX idx_memberships_site ON public.memberships(site_id);

-- 6. channels
CREATE TABLE public.channels (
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

CREATE INDEX idx_channels_site_status ON public.channels(site_id, status);
CREATE INDEX idx_channels_type ON public.channels(channel_type);

-- 7. channel_members
CREATE TABLE public.channel_members (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  channel_id UUID NOT NULL REFERENCES public.channels(id) ON DELETE CASCADE,
  profile_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  can_publish BOOLEAN NOT NULL DEFAULT true,
  can_subscribe BOOLEAN NOT NULL DEFAULT true,
  assigned_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (channel_id, profile_id)
);

CREATE INDEX idx_channel_members_channel ON public.channel_members(channel_id);
CREATE INDEX idx_channel_members_profile ON public.channel_members(profile_id);

-- 8. devices
CREATE TABLE public.devices (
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

CREATE INDEX idx_devices_profile ON public.devices(profile_id);
CREATE INDEX idx_devices_status ON public.devices(status);

-- 9. ptt_sessions (authoritative floor lock per channel; never stores raw audio)
CREATE TABLE public.ptt_sessions (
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

-- Only ONE active (unended) PTT floor lock per channel at a time
CREATE UNIQUE INDEX idx_ptt_one_active_speaker_per_channel
  ON public.ptt_sessions(channel_id)
  WHERE ended_at IS NULL;

CREATE INDEX idx_ptt_sessions_channel_started ON public.ptt_sessions(channel_id, started_at DESC);

-- 10. ptt_events (metadata log — no raw audio blobs stored in PostgreSQL)
CREATE TABLE public.ptt_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id UUID REFERENCES public.ptt_sessions(id) ON DELETE SET NULL,
  channel_id UUID NOT NULL REFERENCES public.channels(id) ON DELETE CASCADE,
  actor_profile_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  event_type public.ptt_event_type NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_ptt_events_channel_created ON public.ptt_events(channel_id, created_at DESC);

-- 11. emergency_alerts
CREATE TABLE public.emergency_alerts (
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

CREATE INDEX idx_emergency_org_status ON public.emergency_alerts(organization_id, status, created_at DESC);

-- 12. audit_logs (append-only security trail)
CREATE TABLE public.audit_logs (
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

CREATE INDEX idx_audit_logs_org_created ON public.audit_logs(organization_id, created_at DESC);
CREATE INDEX idx_audit_logs_action ON public.audit_logs(action);

-- 13. radio_gateways (future physical RF radio bridge registry)
CREATE TABLE public.radio_gateways (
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

CREATE INDEX idx_radio_gateways_site ON public.radio_gateways(site_id);

-- Updated-at triggers
CREATE TRIGGER trg_orgs_updated_at BEFORE UPDATE ON public.organizations FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER trg_sites_updated_at BEFORE UPDATE ON public.sites FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER trg_profiles_updated_at BEFORE UPDATE ON public.profiles FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER trg_channels_updated_at BEFORE UPDATE ON public.channels FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER trg_devices_updated_at BEFORE UPDATE ON public.devices FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER trg_emergencies_updated_at BEFORE UPDATE ON public.emergency_alerts FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER trg_gateways_updated_at BEFORE UPDATE ON public.radio_gateways FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

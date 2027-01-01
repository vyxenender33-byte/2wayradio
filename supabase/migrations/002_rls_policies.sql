-- =============================================================================
-- SIMONE 2WAY RADIO — Row Level Security Policies & Privilege Escalation Guards
-- =============================================================================

-- Security-definer helper functions (avoid recursive RLS evaluation)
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
  SELECT COALESCE(public.current_profile_status() = 'approved' AND public.current_profile_role() = 'super_admin', false);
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

-- Hard block against self-privilege escalation (even if an UPDATE passes RLS)
CREATE OR REPLACE FUNCTION public.prevent_self_privilege_escalation()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() = OLD.id AND NOT public.is_super_admin() THEN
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

CREATE TRIGGER trg_prevent_self_escalation
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.prevent_self_privilege_escalation();

-- Enable RLS on ALL 13 protected tables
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

-- roles: readable by authenticated users; immutable via client API
CREATE POLICY roles_read ON public.roles
  FOR SELECT TO authenticated USING (true);

-- organizations
CREATE POLICY orgs_read_own ON public.organizations
  FOR SELECT TO authenticated
  USING (id = public.current_profile_org() OR public.is_super_admin());

CREATE POLICY orgs_manage_super ON public.organizations
  FOR ALL TO authenticated
  USING (public.is_super_admin())
  WITH CHECK (public.is_super_admin());

-- sites
CREATE POLICY sites_read_org ON public.sites
  FOR SELECT TO authenticated
  USING (organization_id = public.current_profile_org() OR public.is_super_admin());

CREATE POLICY sites_manage_super ON public.sites
  FOR ALL TO authenticated
  USING (public.is_super_admin())
  WITH CHECK (public.is_super_admin());

-- profiles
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

-- New registrations can only insert themselves as pending worker
CREATE POLICY profiles_insert_self_pending ON public.profiles
  FOR INSERT TO authenticated
  WITH CHECK (
    id = auth.uid()
    AND role_key = 'worker'
    AND status = 'pending'
    AND approved_by IS NULL
    AND approved_at IS NULL
  );

-- Users may only edit non-privileged contact info on their own profile; admins manage approval/roles
CREATE POLICY profiles_update_self_or_admin ON public.profiles
  FOR UPDATE TO authenticated
  USING (
    id = auth.uid()
    OR public.is_super_admin()
    OR public.is_site_admin_for(primary_site_id)
  )
  WITH CHECK (
    id = auth.uid()
    OR public.is_super_admin()
    OR (public.is_site_admin_for(primary_site_id) AND role_key <> 'super_admin')
  );

-- memberships
CREATE POLICY memberships_read_self_or_admin ON public.memberships
  FOR SELECT TO authenticated
  USING (
    profile_id = auth.uid()
    OR public.is_super_admin()
    OR public.is_site_admin_for(site_id)
  );

CREATE POLICY memberships_manage_admin ON public.memberships
  FOR ALL TO authenticated
  USING (public.is_super_admin() OR public.is_site_admin_for(site_id))
  WITH CHECK (
    public.is_super_admin()
    OR (public.is_site_admin_for(site_id) AND role_key <> 'super_admin')
  );

-- channels: strictly approved users assigned to the channel (or site/super admins)
CREATE POLICY channels_read_authorized ON public.channels
  FOR SELECT TO authenticated
  USING (
    public.is_approved_user() AND (
      public.is_super_admin()
      OR public.is_site_admin_for(site_id)
      OR EXISTS (
        SELECT 1 FROM public.channel_members cm
        WHERE cm.channel_id = channels.id AND cm.profile_id = auth.uid()
      )
    )
  );

CREATE POLICY channels_manage_admin ON public.channels
  FOR ALL TO authenticated
  USING (public.is_super_admin() OR public.is_site_admin_for(site_id))
  WITH CHECK (public.is_super_admin() OR public.is_site_admin_for(site_id));

-- channel_members
CREATE POLICY channel_members_read_authorized ON public.channel_members
  FOR SELECT TO authenticated
  USING (
    public.is_approved_user() AND (
      profile_id = auth.uid()
      OR EXISTS (
        SELECT 1 FROM public.channels c
        WHERE c.id = channel_members.channel_id
          AND (public.is_super_admin() OR public.is_site_admin_for(c.site_id))
      )
      OR EXISTS (
        SELECT 1 FROM public.channel_members cm_self
        WHERE cm_self.channel_id = channel_members.channel_id
          AND cm_self.profile_id = auth.uid()
      )
    )
  );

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
CREATE POLICY devices_read_own_or_admin ON public.devices
  FOR SELECT TO authenticated
  USING (
    profile_id = auth.uid()
    OR public.is_super_admin()
    OR (site_id IS NOT NULL AND public.is_site_admin_for(site_id))
  );

CREATE POLICY devices_manage_admin ON public.devices
  FOR ALL TO authenticated
  USING (public.is_super_admin() OR (site_id IS NOT NULL AND public.is_site_admin_for(site_id)))
  WITH CHECK (public.is_super_admin() OR (site_id IS NOT NULL AND public.is_site_admin_for(site_id)));

-- ptt_sessions (read by approved channel members; writes strictly via server/service_role)
CREATE POLICY ptt_sessions_read_channel_member ON public.ptt_sessions
  FOR SELECT TO authenticated
  USING (
    public.is_approved_user() AND (
      public.is_super_admin()
      OR EXISTS (
        SELECT 1 FROM public.channel_members cm
        WHERE cm.channel_id = ptt_sessions.channel_id AND cm.profile_id = auth.uid()
      )
    )
  );

-- ptt_events (read by approved channel members or admins; writes strictly server-side)
CREATE POLICY ptt_events_read_authorized ON public.ptt_events
  FOR SELECT TO authenticated
  USING (
    public.is_approved_user() AND (
      public.is_super_admin()
      OR EXISTS (
        SELECT 1 FROM public.channels c
        WHERE c.id = ptt_events.channel_id AND public.is_site_admin_for(c.site_id)
      )
      OR EXISTS (
        SELECT 1 FROM public.channel_members cm
        WHERE cm.channel_id = ptt_events.channel_id AND cm.profile_id = auth.uid()
      )
    )
  );

-- emergency_alerts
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

CREATE POLICY emergencies_insert_approved ON public.emergency_alerts
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_approved_user()
    AND sender_profile_id = auth.uid()
    AND organization_id = public.current_profile_org()
  );

CREATE POLICY emergencies_resolve_admin ON public.emergency_alerts
  FOR UPDATE TO authenticated
  USING (public.is_super_admin() OR public.is_site_admin_for(site_id))
  WITH CHECK (public.is_super_admin() OR public.is_site_admin_for(site_id));

-- audit_logs (strictly Super Admin & Site Admin scoped by site — NO worker access)
CREATE POLICY audit_logs_read_admin_only ON public.audit_logs
  FOR SELECT TO authenticated
  USING (
    public.is_super_admin()
    OR (site_id IS NOT NULL AND public.is_site_admin_for(site_id))
  );

-- radio_gateways
CREATE POLICY radio_gateways_read_approved ON public.radio_gateways
  FOR SELECT TO authenticated
  USING (
    public.is_approved_user()
    AND (public.is_super_admin() OR public.is_site_admin_for(site_id) OR organization_id = public.current_profile_org())
  );

CREATE POLICY radio_gateways_manage_admin ON public.radio_gateways
  FOR ALL TO authenticated
  USING (public.is_super_admin() OR public.is_site_admin_for(site_id))
  WITH CHECK (public.is_super_admin() OR public.is_site_admin_for(site_id));

-- Enable Supabase Realtime publications for non-audio live coordination
ALTER PUBLICATION supabase_realtime ADD TABLE public.ptt_sessions;
ALTER PUBLICATION supabase_realtime ADD TABLE public.emergency_alerts;
ALTER PUBLICATION supabase_realtime ADD TABLE public.channels;

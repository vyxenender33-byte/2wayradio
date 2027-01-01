-- =============================================================================
-- SIMONE 2WAY RADIO — Reference Roles & Optional Starter Organization Seed
-- =============================================================================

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

-- Example starter organization (optional; safe to remove in multi-tenant production)
INSERT INTO public.organizations (name, slug)
VALUES ('Simone Construction Group', 'simone-construction')
ON CONFLICT (slug) DO NOTHING;

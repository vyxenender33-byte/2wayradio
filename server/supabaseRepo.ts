import { getSupabaseAdmin, getSupabaseConfigIssue } from './supabaseClient.ts';
import { isLiveKitConfigured } from './livekit.ts';
import { createRfAdapter } from './rfAdapter.ts';
import type {
  AccountStatus,
  ActiveFloorLock,
  AppRole,
  AuditLog,
  Channel,
  ChannelStatus,
  ChannelType,
  ChannelWithMeta,
  DevicePlatform,
  DeviceRecord,
  DeviceStatus,
  EmergencyAlert,
  EmergencyStatus,
  GatewayProtocol,
  Organization,
  Profile,
  PttEvent,
  RadioGateway,
  RoleDefinition,
  Site,
} from '../src/shared/types.ts';

// ---------------------------------------------------------------------------
// Row Mappers (PostgreSQL snake_case -> canonical camelCase types)
// ---------------------------------------------------------------------------

interface DbOrg {
  id: string;
  name: string;
  slug: string;
  active: boolean;
  created_at: string;
}

interface DbSite {
  id: string;
  organization_id: string;
  name: string;
  code: string;
  location: string | null;
  active: boolean;
  created_at: string;
}

interface DbRole {
  key: AppRole;
  display_name: string;
  description: string;
  rank: number;
  permissions: string[];
}

interface DbProfile {
  id: string;
  organization_id: string | null;
  primary_site_id: string | null;
  email: string;
  full_name: string;
  employee_id: string;
  phone: string | null;
  company_name: string;
  role_key: AppRole;
  status: AccountStatus;
  approved_by: string | null;
  approved_at: string | null;
  suspended_reason: string | null;
  last_seen_at: string | null;
  created_at: string;
  updated_at: string;
}

interface DbMembership {
  profile_id: string;
  site_id: string;
  role_key: AppRole;
  is_primary: boolean;
}

interface DbChannel {
  id: string;
  organization_id: string;
  site_id: string;
  name: string;
  code: string;
  description: string;
  channel_type: ChannelType;
  status: ChannelStatus;
  livekit_room_name: string;
  max_transmission_seconds: number;
  rf_mapped_frequency: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

interface DbChannelMember {
  id: string;
  channel_id: string;
  profile_id: string;
  can_publish: boolean;
  can_subscribe: boolean;
  assigned_by: string | null;
  created_at: string;
}

interface DbDevice {
  id: string;
  organization_id: string;
  profile_id: string | null;
  site_id: string | null;
  label: string;
  platform: DevicePlatform;
  hardware_identifier: string;
  status: DeviceStatus;
  firmware_version: string | null;
  last_active_at: string | null;
  registered_by: string | null;
  revoked_by: string | null;
  revoked_at: string | null;
  created_at: string;
}

interface DbPttSession {
  id: string;
  channel_id: string;
  speaker_profile_id: string;
  transport: 'livekit_webrtc' | 'rf_gateway' | 'signaling_only';
  started_at: string;
  lease_expires_at: string;
  ended_at: string | null;
}

interface DbEmergency {
  id: string;
  organization_id: string;
  site_id: string;
  channel_id: string | null;
  sender_profile_id: string;
  message: string;
  location_note: string | null;
  status: EmergencyStatus;
  acknowledged_by: string | null;
  acknowledged_at: string | null;
  resolved_by: string | null;
  resolved_at: string | null;
  resolution_note: string | null;
  created_at: string;
  updated_at: string;
}

interface DbAudit {
  id: string;
  organization_id: string;
  site_id: string | null;
  actor_profile_id: string | null;
  actor_email: string | null;
  action: string;
  target_type: string;
  target_id: string | null;
  details: Record<string, unknown>;
  created_at: string;
}

interface DbGateway {
  id: string;
  organization_id: string;
  site_id: string;
  name: string;
  protocol: GatewayProtocol;
  vendor_model: string | null;
  endpoint_uri: string | null;
  mapped_channel_id: string | null;
  rf_frequency_label: string | null;
  hardware_integrated: boolean;
  last_heartbeat_at: string | null;
  created_at: string;
}

function mapOrg(r: DbOrg): Organization {
  return {
    id: r.id,
    name: r.name,
    slug: r.slug,
    active: r.active,
    createdAt: r.created_at,
  };
}

function mapSite(r: DbSite): Site {
  return {
    id: r.id,
    organizationId: r.organization_id,
    name: r.name,
    code: r.code,
    location: r.location ?? '',
    active: r.active,
    createdAt: r.created_at,
  };
}

function mapRole(r: DbRole): RoleDefinition {
  return {
    key: r.key,
    displayName: r.display_name,
    description: r.description,
    rank: r.rank,
    permissions: Array.isArray(r.permissions) ? r.permissions : [],
  };
}

function mapProfile(r: DbProfile, assignedSiteIds: string[]): Profile {
  const sites = assignedSiteIds.length > 0
    ? assignedSiteIds
    : r.primary_site_id
      ? [r.primary_site_id]
      : [];
  return {
    id: r.id,
    organizationId: r.organization_id ?? '',
    primarySiteId: r.primary_site_id ?? sites[0] ?? '',
    assignedSiteIds: sites,
    email: r.email,
    fullName: r.full_name,
    employeeId: r.employee_id,
    phone: r.phone ?? '',
    companyName: r.company_name,
    roleKey: r.role_key,
    status: r.status,
    approvedBy: r.approved_by,
    approvedAt: r.approved_at,
    suspendedReason: r.suspended_reason,
    lastSeenAt: r.last_seen_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function mapChannel(r: DbChannel): Channel {
  return {
    id: r.id,
    organizationId: r.organization_id,
    siteId: r.site_id,
    name: r.name,
    code: r.code,
    description: r.description,
    channelType: r.channel_type,
    status: r.status,
    livekitRoomName: r.livekit_room_name,
    maxTransmissionSeconds: r.max_transmission_seconds,
    rfMappedFrequency: r.rf_mapped_frequency,
    createdBy: r.created_by,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function mapDevice(r: DbDevice): DeviceRecord {
  return {
    id: r.id,
    organizationId: r.organization_id,
    profileId: r.profile_id,
    siteId: r.site_id,
    label: r.label,
    platform: r.platform,
    hardwareIdentifier: r.hardware_identifier,
    status: r.status,
    firmwareVersion: r.firmware_version,
    lastActiveAt: r.last_active_at,
    registeredBy: r.registered_by,
    revokedBy: r.revoked_by,
    revokedAt: r.revoked_at,
    createdAt: r.created_at,
  };
}

// ---------------------------------------------------------------------------
// Repository Methods (All 13 Supabase Tables)
// ---------------------------------------------------------------------------

export const supabaseRepo = {
  async getPrimaryOrganization(): Promise<Organization> {
    const db = getSupabaseAdmin();
    const { data, error } = await db
      .from('organizations')
      .select('id, name, slug, active, created_at')
      .order('created_at', { ascending: true })
      .limit(1)
      .single();
    if (error || !data) {
      throw new Error('No organization found in Supabase. Run /supabase/all_in_one_setup.sql first.');
    }
    return mapOrg(data as DbOrg);
  },

  async listSites(organizationId?: string): Promise<Site[]> {
    const db = getSupabaseAdmin();
    let q = db
      .from('sites')
      .select('id, organization_id, name, code, location, active, created_at')
      .order('created_at', { ascending: true });
    if (organizationId) q = q.eq('organization_id', organizationId);
    const { data, error } = await q;
    if (error) throw new Error('Failed to load sites.');
    return ((data ?? []) as DbSite[]).map(mapSite);
  },

  async createSite(input: {
    organizationId: string;
    name: string;
    code: string;
    location: string;
  }): Promise<Site> {
    const db = getSupabaseAdmin();
    const { data, error } = await db
      .from('sites')
      .insert({
        organization_id: input.organizationId,
        name: input.name,
        code: input.code,
        location: input.location,
        active: true,
      })
      .select('id, organization_id, name, code, location, active, created_at')
      .single();
    if (error || !data) {
      if (error?.code === '23505') throw new Error('CONFLICT:Site code already exists.');
      throw new Error('Failed to create site.');
    }
    return mapSite(data as DbSite);
  },

  async listRoles(): Promise<RoleDefinition[]> {
    const db = getSupabaseAdmin();
    const { data, error } = await db
      .from('roles')
      .select('key, display_name, description, rank, permissions')
      .order('rank', { ascending: false });
    if (error) throw new Error('Failed to load roles.');
    return ((data ?? []) as DbRole[]).map(mapRole);
  },

  async hasSuperAdmin(): Promise<boolean> {
    const issue = getSupabaseConfigIssue();
    if (issue) {
      throw new Error(issue);
    }
    const db = getSupabaseAdmin();
    const { data, error, status } = await db
      .from('profiles')
      .select('id')
      .eq('role_key', 'super_admin')
      .eq('status', 'approved')
      .limit(1);
    if (error) {
      console.error('Supabase hasSuperAdmin error:', {
        status,
        code: error.code,
        message: error.message,
        details: error.details,
        hint: error.hint,
      });
      if (
        error.code === '42P01' ||
        error.code === 'PGRST205' ||
        /relation .*profiles.* does not exist/i.test(error.message || '') ||
        /could not find the table/i.test(error.message || '')
      ) {
        throw new Error(
          'Supabase database tables are not created yet. Run /supabase/all_in_one_setup.sql in your Supabase SQL Editor.'
        );
      }
      if (/permission denied for table|permission denied for schema/i.test(error.message || '')) {
        throw new Error(
          `Supabase connected, but database role lacks table grants (${error.message}). Run the GRANT statements from /supabase/all_in_one_setup.sql in your Supabase SQL Editor.`
        );
      }
      if (
        status === 401 ||
        status === 403 ||
        /invalid api key|jwt/i.test(error.message || '')
      ) {
        throw new Error(
          `Supabase rejected the API key (${error.message || `HTTP ${status}`}). Open Supabase → Project Settings → API Keys and verify VITE_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in Settings → Secrets.`
        );
      }
      throw new Error(
        `Supabase initialization check failed: ${error.message || error.code || `HTTP ${status}`}`
      );
    }
    return Array.isArray(data) && data.length > 0;
  },

  async getProfileById(id: string): Promise<Profile | null> {
    const db = getSupabaseAdmin();
    const { data, error } = await db
      .from('profiles')
      .select('*')
      .eq('id', id)
      .maybeSingle();
    if (error || !data) return null;
    const { data: memberships } = await db
      .from('memberships')
      .select('site_id')
      .eq('profile_id', id);
    const siteIds = ((memberships ?? []) as Array<{ site_id: string }>).map((m) => m.site_id);
    return mapProfile(data as DbProfile, siteIds);
  },

  async listProfiles(organizationId: string): Promise<Profile[]> {
    const db = getSupabaseAdmin();
    const [{ data: profiles, error }, { data: memberships }] = await Promise.all([
      db.from('profiles').select('*').eq('organization_id', organizationId).order('created_at', { ascending: false }),
      db.from('memberships').select('profile_id, site_id, role_key, is_primary').eq('organization_id', organizationId),
    ]);
    if (error) throw new Error('Failed to load personnel.');
    const siteMap = new Map<string, string[]>();
    for (const m of (memberships ?? []) as DbMembership[]) {
      const list = siteMap.get(m.profile_id) ?? [];
      if (!list.includes(m.site_id)) list.push(m.site_id);
      siteMap.set(m.profile_id, list);
    }
    return ((profiles ?? []) as DbProfile[]).map((p) =>
      mapProfile(p, siteMap.get(p.id) ?? [])
    );
  },

  async updateProfileLastSeen(profileId: string): Promise<void> {
    const db = getSupabaseAdmin();
    await db
      .from('profiles')
      .update({ last_seen_at: new Date().toISOString() })
      .eq('id', profileId);
  },

  async createProfileWithMembership(input: {
    id: string;
    organizationId: string;
    primarySiteId: string;
    assignedSiteIds: string[];
    email: string;
    fullName: string;
    employeeId: string;
    phone: string;
    companyName: string;
    roleKey: AppRole;
    status: AccountStatus;
    approvedAt?: string | null;
  }): Promise<Profile> {
    const db = getSupabaseAdmin();
    const { data, error } = await db
      .from('profiles')
      .insert({
        id: input.id,
        organization_id: input.organizationId,
        primary_site_id: input.primarySiteId,
        email: input.email,
        full_name: input.fullName,
        employee_id: input.employeeId,
        phone: input.phone || null,
        company_name: input.companyName,
        role_key: input.roleKey,
        status: input.status,
        approved_at: input.approvedAt ?? null,
      })
      .select('*')
      .single();
    if (error || !data) {
      if (error?.code === '23505') {
        throw new Error('CONFLICT:Email or Employee ID already exists.');
      }
      throw new Error('Failed to create employee profile.');
    }

    const membershipRows = Array.from(new Set(input.assignedSiteIds)).map((siteId) => ({
      profile_id: input.id,
      organization_id: input.organizationId,
      site_id: siteId,
      role_key: input.roleKey,
      is_primary: siteId === input.primarySiteId,
    }));
    if (membershipRows.length > 0) {
      await db.from('memberships').upsert(membershipRows, { onConflict: 'profile_id,site_id' });
    }
    return mapProfile(data as DbProfile, input.assignedSiteIds);
  },

  async updateProfileStatus(
    targetId: string,
    status: AccountStatus,
    actorId: string,
    reason?: string
  ): Promise<Profile> {
    const db = getSupabaseAdmin();
    const patch: Record<string, unknown> = { status };
    if (status === 'approved') {
      patch.approved_by = actorId;
      patch.approved_at = new Date().toISOString();
      patch.suspended_reason = null;
    } else if (reason !== undefined) {
      patch.suspended_reason = reason;
    }
    const { error } = await db.from('profiles').update(patch).eq('id', targetId);
    if (error) throw new Error('Failed to update account status.');
    const updated = await this.getProfileById(targetId);
    if (!updated) throw new Error('Profile not found after update.');
    return updated;
  },

  async updateProfileRole(input: {
    targetId: string;
    organizationId: string;
    roleKey: AppRole;
    primarySiteId: string;
    assignedSiteIds: string[];
    actorId: string;
  }): Promise<Profile> {
    const db = getSupabaseAdmin();
    const { error } = await db
      .from('profiles')
      .update({
        role_key: input.roleKey,
        primary_site_id: input.primarySiteId,
      })
      .eq('id', input.targetId);
    if (error) throw new Error('Failed to update role.');

    await db.from('memberships').delete().eq('profile_id', input.targetId);
    const rows = Array.from(new Set(input.assignedSiteIds)).map((siteId) => ({
      profile_id: input.targetId,
      organization_id: input.organizationId,
      site_id: siteId,
      role_key: input.roleKey,
      is_primary: siteId === input.primarySiteId,
      granted_by: input.actorId,
    }));
    if (rows.length > 0) {
      await db.from('memberships').insert(rows);
    }
    const updated = await this.getProfileById(input.targetId);
    if (!updated) throw new Error('Profile not found after role update.');
    return updated;
  },

  async listChannelsRaw(organizationId: string): Promise<Channel[]> {
    const db = getSupabaseAdmin();
    const { data, error } = await db
      .from('channels')
      .select('*')
      .eq('organization_id', organizationId)
      .order('created_at', { ascending: true });
    if (error) throw new Error('Failed to load channels.');
    return ((data ?? []) as DbChannel[]).map(mapChannel);
  },

  async listChannelMembersRaw(): Promise<DbChannelMember[]> {
    const db = getSupabaseAdmin();
    const { data, error } = await db.from('channel_members').select('*');
    if (error) throw new Error('Failed to load channel memberships.');
    return (data ?? []) as DbChannelMember[];
  },

  async listChannelsWithMeta(
    organizationId: string,
    onlineUserIds: Set<string>,
    activeFloors: Map<string, ActiveFloorLock>,
    filterFn?: (ch: Channel, memberIds: string[]) => boolean
  ): Promise<ChannelWithMeta[]> {
    const [channels, members, profiles] = await Promise.all([
      this.listChannelsRaw(organizationId),
      this.listChannelMembersRaw(),
      this.listProfiles(organizationId),
    ]);
    const profileMap = new Map(profiles.map((p) => [p.id, p]));

    return channels
      .filter((ch) => {
        if (!filterFn) return true;
        const mIds = members.filter((m) => m.channel_id === ch.id).map((m) => m.profile_id);
        return filterFn(ch, mIds);
      })
      .map((ch) => {
        const chMembers = members
          .filter((m) => m.channel_id === ch.id)
          .map((m) => {
            const p = profileMap.get(m.profile_id);
            if (!p) return null;
            return {
              profileId: p.id,
              fullName: p.fullName,
              employeeId: p.employeeId,
              roleKey: p.roleKey,
              status: p.status,
              canPublish: m.can_publish,
              canSubscribe: m.can_subscribe,
              online: onlineUserIds.has(p.id),
            };
          })
          .filter((x): x is NonNullable<typeof x> => x !== null);

        return {
          ...ch,
          memberCount: chMembers.length,
          members: chMembers,
          activeFloor: activeFloors.get(ch.id) ?? null,
        };
      });
  },

  async createChannel(input: {
    organizationId: string;
    siteId: string;
    name: string;
    code: string;
    description: string;
    channelType: ChannelType;
    maxTransmissionSeconds: number;
    rfMappedFrequency: string | null;
    createdBy: string;
  }): Promise<Channel> {
    const db = getSupabaseAdmin();
    const roomName = `simone_${input.code.toLowerCase().replace(/[^a-z0-9]/g, '_')}_${Date.now().toString(36)}`;
    const { data, error } = await db
      .from('channels')
      .insert({
        organization_id: input.organizationId,
        site_id: input.siteId,
        name: input.name,
        code: input.code,
        description: input.description,
        channel_type: input.channelType,
        status: 'active',
        livekit_room_name: roomName,
        max_transmission_seconds: input.maxTransmissionSeconds,
        rf_mapped_frequency: input.rfMappedFrequency,
        created_by: input.createdBy,
      })
      .select('*')
      .single();
    if (error || !data) {
      if (error?.code === '23505') throw new Error('CONFLICT:Channel code already exists.');
      throw new Error('Failed to create channel.');
    }
    const ch = mapChannel(data as DbChannel);
    await db.from('channel_members').upsert(
      {
        channel_id: ch.id,
        profile_id: input.createdBy,
        can_publish: true,
        can_subscribe: true,
        assigned_by: input.createdBy,
      },
      { onConflict: 'channel_id,profile_id' }
    );
    return ch;
  },

  async updateChannel(
    channelId: string,
    patch: Partial<{
      name: string;
      description: string;
      status: ChannelStatus;
      channelType: ChannelType;
      maxTransmissionSeconds: number;
      rfMappedFrequency: string | null;
    }>
  ): Promise<Channel> {
    const db = getSupabaseAdmin();
    const dbPatch: Record<string, unknown> = {};
    if (patch.name !== undefined) dbPatch.name = patch.name;
    if (patch.description !== undefined) dbPatch.description = patch.description;
    if (patch.status !== undefined) dbPatch.status = patch.status;
    if (patch.channelType !== undefined) dbPatch.channel_type = patch.channelType;
    if (patch.maxTransmissionSeconds !== undefined) {
      dbPatch.max_transmission_seconds = patch.maxTransmissionSeconds;
    }
    if (patch.rfMappedFrequency !== undefined) {
      dbPatch.rf_mapped_frequency = patch.rfMappedFrequency;
    }
    const { data, error } = await db
      .from('channels')
      .update(dbPatch)
      .eq('id', channelId)
      .select('*')
      .single();
    if (error || !data) throw new Error('Failed to update channel.');
    return mapChannel(data as DbChannel);
  },

  async assignChannelMember(input: {
    channelId: string;
    profileId: string;
    canPublish: boolean;
    canSubscribe: boolean;
    assignedBy: string;
  }): Promise<void> {
    const db = getSupabaseAdmin();
    const { error } = await db.from('channel_members').upsert(
      {
        channel_id: input.channelId,
        profile_id: input.profileId,
        can_publish: input.canPublish,
        can_subscribe: input.canSubscribe,
        assigned_by: input.assignedBy,
      },
      { onConflict: 'channel_id,profile_id' }
    );
    if (error) throw new Error('Failed to assign channel member.');
  },

  async removeChannelMember(channelId: string, profileId: string): Promise<void> {
    const db = getSupabaseAdmin();
    const { error } = await db
      .from('channel_members')
      .delete()
      .eq('channel_id', channelId)
      .eq('profile_id', profileId);
    if (error) throw new Error('Failed to remove channel member.');
  },

  async getChannelMembership(
    channelId: string,
    profileId: string
  ): Promise<{ canPublish: boolean; canSubscribe: boolean } | null> {
    const db = getSupabaseAdmin();
    const { data } = await db
      .from('channel_members')
      .select('can_publish, can_subscribe')
      .eq('channel_id', channelId)
      .eq('profile_id', profileId)
      .maybeSingle();
    if (!data) return null;
    return {
      canPublish: Boolean(data.can_publish),
      canSubscribe: Boolean(data.can_subscribe),
    };
  },

  async listDevices(organizationId: string): Promise<DeviceRecord[]> {
    const db = getSupabaseAdmin();
    const { data, error } = await db
      .from('devices')
      .select('*')
      .eq('organization_id', organizationId)
      .order('created_at', { ascending: false });
    if (error) throw new Error('Failed to load devices.');
    return ((data ?? []) as DbDevice[]).map(mapDevice);
  },

  async createDevice(input: {
    organizationId: string;
    profileId: string | null;
    siteId: string | null;
    label: string;
    platform: DevicePlatform;
    hardwareIdentifier: string;
    firmwareVersion: string | null;
    registeredBy: string;
  }): Promise<DeviceRecord> {
    const db = getSupabaseAdmin();
    const { data, error } = await db
      .from('devices')
      .insert({
        organization_id: input.organizationId,
        profile_id: input.profileId,
        site_id: input.siteId,
        label: input.label,
        platform: input.platform,
        hardware_identifier: input.hardwareIdentifier,
        status: 'active',
        firmware_version: input.firmwareVersion,
        registered_by: input.registeredBy,
      })
      .select('*')
      .single();
    if (error || !data) {
      if (error?.code === '23505') throw new Error('CONFLICT:Hardware identifier already registered.');
      throw new Error('Failed to register device.');
    }
    return mapDevice(data as DbDevice);
  },

  async revokeDevice(deviceId: string, actorId: string): Promise<DeviceRecord> {
    const db = getSupabaseAdmin();
    const { data, error } = await db
      .from('devices')
      .update({
        status: 'revoked',
        revoked_by: actorId,
        revoked_at: new Date().toISOString(),
      })
      .eq('id', deviceId)
      .select('*')
      .single();
    if (error || !data) throw new Error('Failed to revoke device.');
    return mapDevice(data as DbDevice);
  },

  async listGateways(organizationId: string): Promise<RadioGateway[]> {
    const db = getSupabaseAdmin();
    const [{ data, error }, sites, channels] = await Promise.all([
      db.from('radio_gateways').select('*').eq('organization_id', organizationId).order('created_at', { ascending: true }),
      this.listSites(organizationId),
      this.listChannelsRaw(organizationId),
    ]);
    if (error) throw new Error('Failed to load RF gateways.');
    const siteMap = new Map(sites.map((s) => [s.id, s.name]));
    const chMap = new Map(channels.map((c) => [c.id, c.name]));

    return ((data ?? []) as DbGateway[]).map((g) => {
      const adapter = createRfAdapter(g.protocol);
      return {
        id: g.id,
        organizationId: g.organization_id,
        siteId: g.site_id,
        siteName: siteMap.get(g.site_id) ?? 'Unknown Site',
        name: g.name,
        protocol: g.protocol,
        vendorModel: g.vendor_model,
        endpointUri: g.endpoint_uri,
        mappedChannelId: g.mapped_channel_id,
        mappedChannelName: g.mapped_channel_id ? chMap.get(g.mapped_channel_id) ?? null : null,
        rfFrequencyLabel: g.rf_frequency_label,
        hardwareIntegrated: adapter.hardwareIntegrated,
        status: adapter.getStatus(),
        capabilities: adapter.getCapabilities(),
        note: 'Offline RF is hardware-dependent and not implemented until compatible equipment and gateway are connected.',
        lastHeartbeatAt: g.last_heartbeat_at,
        createdAt: g.created_at,
      };
    });
  },

  async createGateway(input: {
    organizationId: string;
    siteId: string;
    name: string;
    protocol: GatewayProtocol;
    vendorModel: string | null;
    endpointUri: string | null;
    mappedChannelId: string | null;
    rfFrequencyLabel: string | null;
  }): Promise<RadioGateway> {
    const db = getSupabaseAdmin();
    const adapter = createRfAdapter(input.protocol);
    const { data, error } = await db
      .from('radio_gateways')
      .insert({
        organization_id: input.organizationId,
        site_id: input.siteId,
        name: input.name,
        protocol: input.protocol,
        vendor_model: input.vendorModel,
        endpoint_uri: input.endpointUri,
        mapped_channel_id: input.mappedChannelId,
        rf_frequency_label: input.rfFrequencyLabel,
        hardware_integrated: adapter.hardwareIntegrated,
        status: adapter.getStatus(),
        capabilities: adapter.getCapabilities(),
      })
      .select('*')
      .single();
    if (error || !data) throw new Error('Failed to register RF gateway.');
    const g = data as DbGateway;
    return {
      id: g.id,
      organizationId: g.organization_id,
      siteId: g.site_id,
      name: g.name,
      protocol: g.protocol,
      vendorModel: g.vendor_model,
      endpointUri: g.endpoint_uri,
      mappedChannelId: g.mapped_channel_id,
      rfFrequencyLabel: g.rf_frequency_label,
      hardwareIntegrated: adapter.hardwareIntegrated,
      status: adapter.getStatus(),
      capabilities: adapter.getCapabilities(),
      note: 'Offline RF is hardware-dependent and not implemented until compatible equipment and gateway are connected.',
      lastHeartbeatAt: g.last_heartbeat_at,
      createdAt: g.created_at,
    };
  },

  async listEmergencies(organizationId: string): Promise<EmergencyAlert[]> {
    const db = getSupabaseAdmin();
    const [{ data, error }, sites, channels, profiles] = await Promise.all([
      db.from('emergency_alerts').select('*').eq('organization_id', organizationId).order('created_at', { ascending: false }).limit(100),
      this.listSites(organizationId),
      this.listChannelsRaw(organizationId),
      this.listProfiles(organizationId),
    ]);
    if (error) throw new Error('Failed to load emergency alerts.');
    const siteMap = new Map(sites.map((s) => [s.id, s.name]));
    const chMap = new Map(channels.map((c) => [c.id, c.name]));
    const pMap = new Map(profiles.map((p) => [p.id, p]));

    return ((data ?? []) as DbEmergency[]).map((e) => {
      const sender = pMap.get(e.sender_profile_id);
      const ack = e.acknowledged_by ? pMap.get(e.acknowledged_by) : null;
      const res = e.resolved_by ? pMap.get(e.resolved_by) : null;
      return {
        id: e.id,
        organizationId: e.organization_id,
        siteId: e.site_id,
        siteName: siteMap.get(e.site_id) ?? 'Unknown Site',
        channelId: e.channel_id,
        channelName: e.channel_id ? chMap.get(e.channel_id) ?? null : null,
        senderProfileId: e.sender_profile_id,
        senderName: sender?.fullName ?? 'Unknown',
        senderEmployeeId: sender?.employeeId ?? '—',
        message: e.message,
        locationNote: e.location_note,
        status: e.status,
        acknowledgedBy: ack?.fullName ?? null,
        acknowledgedAt: e.acknowledged_at,
        resolvedBy: res?.fullName ?? null,
        resolvedAt: e.resolved_at,
        resolutionNote: e.resolution_note,
        createdAt: e.created_at,
        updatedAt: e.updated_at,
      };
    });
  },

  async createEmergency(input: {
    organizationId: string;
    siteId: string;
    channelId: string | null;
    senderProfileId: string;
    message: string;
    locationNote: string | null;
  }): Promise<EmergencyAlert> {
    const db = getSupabaseAdmin();
    const { data, error } = await db
      .from('emergency_alerts')
      .insert({
        organization_id: input.organizationId,
        site_id: input.siteId,
        channel_id: input.channelId,
        sender_profile_id: input.senderProfileId,
        message: input.message,
        location_note: input.locationNote,
        status: 'active',
      })
      .select('id')
      .single();
    if (error || !data) throw new Error('Failed to create emergency alert.');
    const all = await this.listEmergencies(input.organizationId);
    const created = all.find((e) => e.id === data.id);
    if (!created) throw new Error('Emergency alert created but could not be reloaded.');
    return created;
  },

  async updateEmergencyStatus(input: {
    organizationId: string;
    alertId: string;
    status: 'acknowledged' | 'resolved';
    actorId: string;
    resolutionNote?: string;
  }): Promise<EmergencyAlert> {
    const db = getSupabaseAdmin();
    const now = new Date().toISOString();
    const patch: Record<string, unknown> = { status: input.status };
    if (input.status === 'acknowledged') {
      patch.acknowledged_by = input.actorId;
      patch.acknowledged_at = now;
    } else {
      patch.resolved_by = input.actorId;
      patch.resolved_at = now;
      patch.resolution_note = input.resolutionNote ?? 'Resolved by site command.';
    }
    const { error } = await db
      .from('emergency_alerts')
      .update(patch)
      .eq('id', input.alertId);
    if (error) throw new Error('Failed to update emergency alert.');
    const all = await this.listEmergencies(input.organizationId);
    const updated = all.find((e) => e.id === input.alertId);
    if (!updated) throw new Error('Emergency alert not found.');
    return updated;
  },

  async addAuditLog(input: {
    organizationId: string;
    siteId: string | null;
    actorProfileId: string | null;
    actorEmail: string | null;
    action: string;
    targetType: string;
    targetId: string | null;
    details: Record<string, unknown>;
  }): Promise<void> {
    const db = getSupabaseAdmin();
    await db.from('audit_logs').insert({
      organization_id: input.organizationId,
      site_id: input.siteId,
      actor_profile_id: input.actorProfileId,
      actor_email: input.actorEmail,
      action: input.action,
      target_type: input.targetType,
      target_id: input.targetId,
      details: input.details,
    });
  },

  async listAuditLogs(organizationId: string, limit = 200): Promise<AuditLog[]> {
    const db = getSupabaseAdmin();
    const [{ data, error }, profiles] = await Promise.all([
      db.from('audit_logs').select('*').eq('organization_id', organizationId).order('created_at', { ascending: false }).limit(limit),
      this.listProfiles(organizationId),
    ]);
    if (error) throw new Error('Failed to load audit logs.');
    const pMap = new Map(profiles.map((p) => [p.id, p]));
    return ((data ?? []) as DbAudit[]).map((a) => ({
      id: a.id,
      organizationId: a.organization_id,
      siteId: a.site_id,
      actorProfileId: a.actor_profile_id,
      actorEmail: a.actor_email,
      actorName: a.actor_profile_id ? pMap.get(a.actor_profile_id)?.fullName ?? null : null,
      action: a.action,
      targetType: a.target_type,
      targetId: a.target_id,
      details: a.details ?? {},
      createdAt: a.created_at,
    }));
  },

  // Authoritative PTT session persistence in PostgreSQL (enforced by partial unique index)
  async openPttSession(
    channelId: string,
    speaker: Profile,
    maxSeconds: number
  ): Promise<{ ok: true; floor: ActiveFloorLock } | { ok: false; reason: 'busy' | 'error' }> {
    const db = getSupabaseAdmin();
    const nowMs = Date.now();
    const transport = isLiveKitConfigured() ? 'livekit_webrtc' : 'signaling_only';
    const leaseExpiresAt = new Date(nowMs + maxSeconds * 1000).toISOString();

    // First clean up any expired unended session for this channel
    await db
      .from('ptt_sessions')
      .update({ ended_at: new Date(nowMs).toISOString(), end_reason: 'floor_timeout' })
      .eq('channel_id', channelId)
      .is('ended_at', null)
      .lt('lease_expires_at', new Date(nowMs).toISOString());

    const { data, error } = await db
      .from('ptt_sessions')
      .insert({
        channel_id: channelId,
        speaker_profile_id: speaker.id,
        transport,
        lease_expires_at: leaseExpiresAt,
      })
      .select('id, channel_id, speaker_profile_id, transport, started_at, lease_expires_at')
      .single();

    if (error) {
      if (error.code === '23505') return { ok: false, reason: 'busy' };
      return { ok: false, reason: 'error' };
    }
    const row = data as DbPttSession;
    return {
      ok: true,
      floor: {
        sessionId: row.id,
        channelId: row.channel_id,
        speakerProfileId: row.speaker_profile_id,
        speakerName: speaker.fullName,
        speakerEmployeeId: speaker.employeeId,
        speakerRole: speaker.roleKey,
        transport: row.transport,
        startedAt: row.started_at,
        leaseExpiresAt: row.lease_expires_at,
      },
    };
  },

  async closePttSession(
    channelId: string,
    endReason: string
  ): Promise<void> {
    const db = getSupabaseAdmin();
    await db
      .from('ptt_sessions')
      .update({
        ended_at: new Date().toISOString(),
        end_reason: endReason,
      })
      .eq('channel_id', channelId)
      .is('ended_at', null);
  },

  async addPttEvent(input: {
    sessionId: string | null;
    channelId: string;
    actorProfileId: string | null;
    eventType: PttEvent['eventType'];
    details: string;
  }): Promise<void> {
    const db = getSupabaseAdmin();
    await db.from('ptt_events').insert({
      session_id: input.sessionId,
      channel_id: input.channelId,
      actor_profile_id: input.actorProfileId,
      event_type: input.eventType,
      metadata: { details: input.details },
    });
  },
};

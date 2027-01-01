import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import type {
  AccountStatus,
  AppRole,
  AuditLog,
  Channel,
  ChannelMember,
  DeviceRecord,
  EmergencyAlert,
  Organization,
  PttEvent,
  RadioGateway,
  RoleDefinition,
  Site,
} from '../src/shared/types.ts';
import { hashPassword } from './security.ts';

export interface StoredProfile {
  id: string;
  organizationId: string;
  primarySiteId: string;
  assignedSiteIds: string[];
  email: string;
  passwordHash: string;
  fullName: string;
  employeeId: string;
  phone: string;
  companyName: string;
  roleKey: AppRole;
  status: AccountStatus;
  approvedBy: string | null;
  approvedAt: string | null;
  suspendedReason: string | null;
  lastSeenAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface StoredSession {
  tokenHash: string;
  profileId: string;
  createdAt: string;
  expiresAt: string;
}

export interface DatabaseSchema {
  organization: Organization;
  sites: Site[];
  roles: RoleDefinition[];
  profiles: StoredProfile[];
  channels: Channel[];
  channelMembers: ChannelMember[];
  devices: DeviceRecord[];
  pttEvents: PttEvent[];
  emergencyAlerts: EmergencyAlert[];
  auditLogs: AuditLog[];
  radioGateways: RadioGateway[];
  sessions: StoredSession[];
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const STORE_PATH = path.join(DATA_DIR, 'simone-store.json');

const REFERENCE_ROLES: RoleDefinition[] = [
  {
    key: 'super_admin',
    displayName: 'Super Admin',
    description:
      'Full organization-wide access across sites, personnel, channels, devices, gateways, and audit records.',
    rank: 100,
    permissions: [
      'org:manage',
      'sites:manage',
      'users:approve',
      'users:role',
      'channels:manage',
      'devices:manage',
      'gateways:manage',
      'emergencies:resolve',
      'audit:read',
      'ptt:transmit',
      'ptt:preempt',
    ],
  },
  {
    key: 'site_admin',
    displayName: 'Site Admin',
    description:
      'Manages assigned construction sites, approvals, channels, devices, and site-scoped audit records.',
    rank: 75,
    permissions: [
      'users:approve',
      'channels:manage',
      'devices:manage',
      'emergencies:resolve',
      'audit:read_site',
      'ptt:transmit',
    ],
  },
  {
    key: 'supervisor',
    displayName: 'Supervisor',
    description:
      'Accesses assigned site teams, monitors emergency alerts, and coordinates assigned channels.',
    rank: 50,
    permissions: ['emergencies:acknowledge', 'ptt:transmit', 'team:view'],
  },
  {
    key: 'worker',
    displayName: 'Worker',
    description:
      'Accesses only approved assigned radio channels and can trigger emergency alerts.',
    rank: 10,
    permissions: ['ptt:transmit_assigned', 'emergency:send'],
  },
];

function createInitialStore(): DatabaseSchema {
  const now = new Date().toISOString();
  const orgId = 'org-simone-001';
  const siteAlphaId = 'site-north-tower';
  const siteBridgeId = 'site-harbor-bridge';
  const siteYardId = 'site-east-yard';

  const channels: Channel[] = [
    {
      id: 'ch-general-all',
      organizationId: orgId,
      siteId: siteAlphaId,
      name: 'CH 01 — Site General',
      code: 'GEN-01',
      description: 'Primary daily coordination channel for North Tower Alpha crews.',
      channelType: 'general',
      status: 'active',
      livekitRoomName: 'simone_org_001_gen_01',
      maxTransmissionSeconds: 45,
      rfMappedFrequency: null,
      createdBy: null,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'ch-engineering',
      organizationId: orgId,
      siteId: siteAlphaId,
      name: 'CH 02 — Structural Engineering',
      code: 'ENG-02',
      description: 'Tower crane lifts, steel erection tolerances, and structural sign-offs.',
      channelType: 'engineering',
      status: 'active',
      livekitRoomName: 'simone_org_001_eng_02',
      maxTransmissionSeconds: 60,
      rfMappedFrequency: null,
      createdBy: null,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'ch-safety',
      organizationId: orgId,
      siteId: siteBridgeId,
      name: 'CH 03 — HSE Safety Watch',
      code: 'HSE-03',
      description: 'Safety officers, hazard clearances, confined space, and wind monitoring.',
      channelType: 'safety',
      status: 'active',
      livekitRoomName: 'simone_org_001_hse_03',
      maxTransmissionSeconds: 45,
      rfMappedFrequency: null,
      createdBy: null,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'ch-logistics',
      organizationId: orgId,
      siteId: siteYardId,
      name: 'CH 04 — Logistics & Rigging',
      code: 'LOG-04',
      description: 'Concrete pours, gate dispatch, flatbed staging, and laydown yard routing.',
      channelType: 'logistics',
      status: 'active',
      livekitRoomName: 'simone_org_001_log_04',
      maxTransmissionSeconds: 45,
      rfMappedFrequency: null,
      createdBy: null,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'ch-emergency',
      organizationId: orgId,
      siteId: siteAlphaId,
      name: 'CH 99 — Emergency Priority',
      code: 'EMG-99',
      description: 'High-priority emergency broadcast channel across site leadership.',
      channelType: 'emergency',
      status: 'active',
      livekitRoomName: 'simone_org_001_emg_99',
      maxTransmissionSeconds: 90,
      rfMappedFrequency: null,
      createdBy: null,
      createdAt: now,
      updatedAt: now,
    },
  ];

  const radioGateways: RadioGateway[] = [
    {
      id: 'gw-dmr-alpha',
      organizationId: orgId,
      siteId: siteAlphaId,
      name: 'North Tower DMR Repeater Bridge',
      protocol: 'dmr_tier2',
      vendorModel: 'Pending compatible DMR Tier II IP gateway hardware',
      endpointUri: null,
      mappedChannelId: 'ch-general-all',
      rfFrequencyLabel: 'TBD (Licensed UHF/VHF)',
      hardwareIntegrated: false,
      status: 'unconfigured',
      capabilities: { ptt: false, audioBridge: false, telemetry: false },
      note: 'Offline RF is hardware-dependent and not implemented until physical repeater and RoIP gateway equipment are connected.',
      lastHeartbeatAt: null,
      createdAt: now,
    },
    {
      id: 'gw-roip-bridge',
      organizationId: orgId,
      siteId: siteBridgeId,
      name: 'Harbor Span RoIP Trunk Adapter',
      protocol: 'analog_roip',
      vendorModel: 'Pending physical RoIP interface unit',
      endpointUri: null,
      mappedChannelId: 'ch-safety',
      rfFrequencyLabel: 'TBD (Licensed Site Band)',
      hardwareIntegrated: false,
      status: 'unconfigured',
      capabilities: { ptt: false, audioBridge: false, telemetry: false },
      note: 'Standard smartphones cannot transmit 2-3 km off-grid RF without dedicated external radio transceivers and gateway infrastructure.',
      lastHeartbeatAt: null,
      createdAt: now,
    },
  ];

  return {
    organization: {
      id: orgId,
      name: 'Simone Construction Group',
      slug: 'simone-construction',
      active: true,
      createdAt: now,
    },
    sites: [
      {
        id: siteAlphaId,
        organizationId: orgId,
        name: 'North Tower Alpha',
        code: 'NTA',
        location: 'Downtown Commercial District',
        active: true,
        createdAt: now,
      },
      {
        id: siteBridgeId,
        organizationId: orgId,
        name: 'Harbor Bridge Span',
        code: 'HBS',
        location: 'West Harbor Crossing',
        active: true,
        createdAt: now,
      },
      {
        id: siteYardId,
        organizationId: orgId,
        name: 'East Logistics Yard',
        code: 'ELY',
        location: 'Industrial Corridor Gate B',
        active: true,
        createdAt: now,
      },
    ],
    roles: REFERENCE_ROLES,
    profiles: [],
    channels,
    channelMembers: [],
    devices: [],
    pttEvents: [],
    emergencyAlerts: [],
    auditLogs: [],
    radioGateways,
    sessions: [],
  };
}

class SimoneStore {
  private data: DatabaseSchema;

  constructor() {
    this.data = this.load();
  }

  private load(): DatabaseSchema {
    try {
      if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
      }
      if (fs.existsSync(STORE_PATH)) {
        const raw = fs.readFileSync(STORE_PATH, 'utf8');
        const parsed = JSON.parse(raw) as DatabaseSchema;
        if (parsed && parsed.organization && Array.isArray(parsed.profiles)) {
          return parsed;
        }
      }
    } catch (err) {
      console.error('Failed to read store file, initializing fresh store:', err);
    }
    const fresh = createInitialStore();
    this.persist(fresh);
    return fresh;
  }

  private persist(snapshot: DatabaseSchema = this.data): void {
    try {
      if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
      }
      const tempPath = `${STORE_PATH}.tmp`;
      fs.writeFileSync(tempPath, JSON.stringify(snapshot, null, 2), {
        encoding: 'utf8',
        mode: 0o600,
      });
      fs.renameSync(tempPath, STORE_PATH);
    } catch (err) {
      console.error('Failed to persist store:', err);
    }
  }

  public get db(): DatabaseSchema {
    return this.data;
  }

  public save(): void {
    // Keep audit logs & PTT events bounded to prevent unbounded growth
    if (this.data.auditLogs.length > 2000) {
      this.data.auditLogs = this.data.auditLogs.slice(0, 2000);
    }
    if (this.data.pttEvents.length > 1000) {
      this.data.pttEvents = this.data.pttEvents.slice(0, 1000);
    }
    const now = Date.now();
    this.data.sessions = this.data.sessions.filter(
      (s) => new Date(s.expiresAt).getTime() > now
    );
    this.persist();
  }

  public hasSuperAdmin(): boolean {
    return this.data.profiles.some(
      (p) => p.roleKey === 'super_admin' && p.status === 'approved'
    );
  }

  public bootstrapSuperAdmin(params: {
    email: string;
    password: string;
    fullName: string;
    employeeId: string;
    phone: string;
    companyName: string;
  }): StoredProfile {
    if (this.hasSuperAdmin()) {
      throw new Error('ALREADY_INITIALIZED');
    }
    const now = new Date().toISOString();
    const defaultSite = this.data.sites[0];
    if (params.companyName.trim().length >= 2) {
      this.data.organization.name = params.companyName.trim();
    }

    const profile: StoredProfile = {
      id: crypto.randomUUID(),
      organizationId: this.data.organization.id,
      primarySiteId: defaultSite.id,
      assignedSiteIds: this.data.sites.map((s) => s.id),
      email: params.email.toLowerCase(),
      passwordHash: hashPassword(params.password),
      fullName: params.fullName,
      employeeId: params.employeeId.toUpperCase(),
      phone: params.phone,
      companyName: this.data.organization.name,
      roleKey: 'super_admin',
      status: 'approved',
      approvedBy: null,
      approvedAt: now,
      suspendedReason: null,
      lastSeenAt: now,
      createdAt: now,
      updatedAt: now,
    };
    this.data.profiles.push(profile);

    // Assign Super Admin to all starter channels
    for (const ch of this.data.channels) {
      this.data.channelMembers.push({
        id: crypto.randomUUID(),
        channelId: ch.id,
        profileId: profile.id,
        canPublish: true,
        canSubscribe: true,
        assignedBy: profile.id,
        createdAt: now,
      });
    }

    this.addAudit({
      siteId: null,
      actorProfileId: profile.id,
      actorEmail: profile.email,
      actorName: profile.fullName,
      action: 'system.bootstrap_super_admin',
      targetType: 'profile',
      targetId: profile.id,
      details: { employeeId: profile.employeeId, organization: this.data.organization.name },
    });

    this.save();
    return profile;
  }

  public addAudit(entry: {
    siteId: string | null;
    actorProfileId: string | null;
    actorEmail: string | null;
    actorName: string | null;
    action: string;
    targetType: string;
    targetId: string | null;
    details: Record<string, unknown>;
  }): AuditLog {
    const log: AuditLog = {
      id: crypto.randomUUID(),
      organizationId: this.data.organization.id,
      siteId: entry.siteId,
      actorProfileId: entry.actorProfileId,
      actorEmail: entry.actorEmail,
      actorName: entry.actorName,
      action: entry.action,
      targetType: entry.targetType,
      targetId: entry.targetId,
      details: entry.details,
      createdAt: new Date().toISOString(),
    };
    this.data.auditLogs.unshift(log);
    return log;
  }

  public addPttEvent(entry: Omit<PttEvent, 'id' | 'createdAt'>): PttEvent {
    const event: PttEvent = {
      ...entry,
      id: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
    };
    this.data.pttEvents.unshift(event);
    return event;
  }

  public stripSensitive(profile: StoredProfile) {
    const { passwordHash: _ignored, ...safe } = profile;
    return safe;
  }
}

export const store = new SimoneStore();

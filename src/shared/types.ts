// Shared canonical contracts for SIMONE 2WAY RADIO
// Designed so Web, Android (Kotlin), iOS (Swift), and RF Gateways share one backend contract.

export type AppRole = 'super_admin' | 'site_admin' | 'supervisor' | 'worker';

export type AccountStatus =
  | 'pending'
  | 'approved'
  | 'suspended'
  | 'revoked'
  | 'deactivated';

export type ChannelType =
  | 'general'
  | 'engineering'
  | 'safety'
  | 'security'
  | 'logistics'
  | 'emergency'
  | 'private';

export type ChannelStatus = 'active' | 'muted' | 'archived';

export type DevicePlatform = 'web' | 'android' | 'ios' | 'rf_handset' | 'rf_gateway';
export type DeviceStatus = 'active' | 'revoked' | 'lost';

export type EmergencyStatus = 'active' | 'acknowledged' | 'resolved';

export type GatewayProtocol =
  | 'dmr_tier2'
  | 'dmr_tier3'
  | 'p25'
  | 'tetra'
  | 'lora_mesh'
  | 'analog_roip';

export type GatewayStatus = 'unconfigured' | 'offline' | 'online' | 'degraded';

export type RadioMode = 'online' | 'offline_rf_gateway';

export interface Organization {
  id: string;
  name: string;
  slug: string;
  active: boolean;
  createdAt: string;
}

export interface Site {
  id: string;
  organizationId: string;
  name: string;
  code: string;
  location: string;
  active: boolean;
  createdAt: string;
}

export interface RoleDefinition {
  key: AppRole;
  displayName: string;
  description: string;
  rank: number;
  permissions: string[];
}

export interface Profile {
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
  approvedBy: string | null;
  approvedAt: string | null;
  suspendedReason: string | null;
  lastSeenAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Channel {
  id: string;
  organizationId: string;
  siteId: string;
  name: string;
  code: string;
  description: string;
  channelType: ChannelType;
  status: ChannelStatus;
  livekitRoomName: string;
  maxTransmissionSeconds: number;
  rfMappedFrequency: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ChannelMember {
  id: string;
  channelId: string;
  profileId: string;
  canPublish: boolean;
  canSubscribe: boolean;
  assignedBy: string | null;
  createdAt: string;
}

export interface ChannelWithMeta extends Channel {
  memberCount: number;
  members: Array<{
    profileId: string;
    fullName: string;
    employeeId: string;
    roleKey: AppRole;
    status: AccountStatus;
    canPublish: boolean;
    canSubscribe: boolean;
    online: boolean;
  }>;
  activeFloor: ActiveFloorLock | null;
}

export interface DeviceRecord {
  id: string;
  organizationId: string;
  profileId: string | null;
  siteId: string | null;
  label: string;
  platform: DevicePlatform;
  hardwareIdentifier: string;
  status: DeviceStatus;
  firmwareVersion: string | null;
  lastActiveAt: string | null;
  registeredBy: string | null;
  revokedBy: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface ActiveFloorLock {
  sessionId: string;
  channelId: string;
  speakerProfileId: string;
  speakerName: string;
  speakerEmployeeId: string;
  speakerRole: AppRole;
  transport: 'livekit_webrtc' | 'rf_gateway' | 'signaling_only';
  startedAt: string;
  leaseExpiresAt: string;
}

export interface PttEvent {
  id: string;
  sessionId: string | null;
  channelId: string;
  actorProfileId: string | null;
  actorName: string;
  eventType:
    | 'floor_requested'
    | 'floor_granted'
    | 'floor_denied_busy'
    | 'floor_released'
    | 'floor_timeout'
    | 'connection_lost'
    | 'emergency_preempt';
  details: string;
  createdAt: string;
}

export interface EmergencyAlert {
  id: string;
  organizationId: string;
  siteId: string;
  siteName: string;
  channelId: string | null;
  channelName: string | null;
  senderProfileId: string;
  senderName: string;
  senderEmployeeId: string;
  message: string;
  locationNote: string | null;
  status: EmergencyStatus;
  acknowledgedBy: string | null;
  acknowledgedAt: string | null;
  resolvedBy: string | null;
  resolvedAt: string | null;
  resolutionNote: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AuditLog {
  id: string;
  organizationId: string;
  siteId: string | null;
  actorProfileId: string | null;
  actorEmail: string | null;
  actorName: string | null;
  action: string;
  targetType: string;
  targetId: string | null;
  details: Record<string, unknown>;
  createdAt: string;
}

export interface RadioGateway {
  id: string;
  organizationId: string;
  siteId: string;
  siteName?: string;
  name: string;
  protocol: GatewayProtocol;
  vendorModel: string | null;
  endpointUri: string | null;
  mappedChannelId: string | null;
  mappedChannelName?: string | null;
  rfFrequencyLabel: string | null;
  hardwareIntegrated: boolean;
  status: GatewayStatus;
  capabilities: {
    ptt: boolean;
    audioBridge: boolean;
    telemetry: boolean;
  };
  note: string;
  lastHeartbeatAt: string | null;
  createdAt: string;
}

export interface SystemStatus {
  initialized: boolean;
  supabaseConfigured: boolean;
  livekitConfigured: boolean;
  livekitUrl: string | null;
  rfGatewayEnvConfigured: boolean;
  activeStoreMode: 'server_local_persistent' | 'supabase_external';
}

export interface DashboardSummary {
  totalPersonnel: number;
  approvedPersonnel: number;
  pendingApprovals: number;
  suspendedAccounts: number;
  revokedAccounts: number;
  onlineUsers: number;
  activeChannels: number;
  totalChannels: number;
  activeTransmissions: number;
  openEmergencies: number;
  activeDevices: number;
  rfGatewaysCount: number;
  recentActivity: AuditLog[];
  activeFloors: ActiveFloorLock[];
}

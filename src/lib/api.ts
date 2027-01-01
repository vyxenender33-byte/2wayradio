import type {
  ActiveFloorLock,
  AuditLog,
  ChannelType,
  ChannelWithMeta,
  DashboardSummary,
  DevicePlatform,
  DeviceRecord,
  EmergencyAlert,
  GatewayProtocol,
  Organization,
  Profile,
  PttEvent,
  RadioGateway,
  RoleDefinition,
  Site,
  SystemStatus,
} from '../shared/types';

// Security: session token lives strictly in JS memory (never localStorage or sessionStorage).
let memoryToken: string | null = null;

export function setAuthToken(token: string | null): void {
  memoryToken = token;
}

export function getAuthToken(): string | null {
  return memoryToken;
}

export class ApiError extends Error {
  status: number;
  data: Record<string, unknown>;
  constructor(status: number, message: string, data: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((options.headers as Record<string, string>) || {}),
  };
  if (memoryToken) {
    headers.Authorization = `Bearer ${memoryToken}`;
  }

  const res = await fetch(path, {
    ...options,
    headers,
  });

  let data: Record<string, unknown> = {};
  try {
    data = (await res.json()) as Record<string, unknown>;
  } catch {
    data = {};
  }

  if (!res.ok) {
    const message =
      typeof data.error === 'string' ? data.error : `Request failed (${res.status})`;
    throw new ApiError(res.status, message, data);
  }
  return data as T;
}

export interface MeResponse {
  profile: Profile;
  organization: Organization;
  sites: Site[];
  roles: RoleDefinition[];
  channels: ChannelWithMeta[];
  onlineUserIds: string[];
  livekitConfigured: boolean;
  openEmergencies: EmergencyAlert[];
}

export interface PersonnelRecord extends Profile {
  online: boolean;
  channelIds: string[];
}

export interface LiveKitTokenResponse {
  configured: boolean;
  url: string | null;
  roomName: string;
  token: string | null;
  expiresAt: string | null;
  canPublish: boolean;
  canSubscribe: boolean;
  setupMessage?: string;
}

export const api = {
  getSystemStatus: () => request<SystemStatus>('/api/system/status'),
  getPublicSites: () =>
    request<{
      organizationName: string;
      sites: Array<{ id: string; name: string; code: string; location: string }>;
    }>('/api/meta/sites'),

  bootstrap: (payload: {
    fullName: string;
    email: string;
    password: string;
    employeeId: string;
    phone: string;
    companyName: string;
    bootstrapSecret?: string;
  }) =>
    request<{ token: string; profile: Profile }>('/api/auth/bootstrap', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  login: (email: string, password: string) =>
    request<{ token: string; profile: Profile }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }),

  register: (payload: {
    fullName: string;
    email: string;
    password: string;
    employeeId: string;
    phone: string;
    companyName: string;
    siteId: string;
  }) =>
    request<{ message: string; status: string }>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  logout: () =>
    request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),

  me: () => request<MeResponse>('/api/auth/me'),

  getSummary: () => request<DashboardSummary>('/api/dashboard/summary'),

  getSites: () => request<{ sites: Site[] }>('/api/sites'),
  createSite: (payload: { name: string; code: string; location: string }) =>
    request<{ site: Site }>('/api/sites', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getPersonnel: () => request<{ personnel: PersonnelRecord[] }>('/api/personnel'),
  updatePersonnelStatus: (
    id: string,
    status: Profile['status'],
    reason?: string
  ) =>
    request<{ profile: Profile }>(`/api/personnel/${encodeURIComponent(id)}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status, reason }),
    }),
  updatePersonnelRole: (
    id: string,
    payload: {
      roleKey: Profile['roleKey'];
      assignedSiteIds: string[];
      primarySiteId: string;
    }
  ) =>
    request<{ profile: Profile }>(`/api/personnel/${encodeURIComponent(id)}/role`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  getChannels: (includeArchived = false) =>
    request<{ channels: ChannelWithMeta[] }>(
      `/api/channels?includeArchived=${includeArchived ? 'true' : 'false'}`
    ),
  createChannel: (payload: {
    name: string;
    code: string;
    description: string;
    siteId: string;
    channelType: ChannelType;
    maxTransmissionSeconds: number;
    rfMappedFrequency?: string | null;
  }) =>
    request<{ channel: ChannelWithMeta }>('/api/channels', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateChannel: (
    id: string,
    payload: Partial<{
      name: string;
      description: string;
      status: ChannelWithMeta['status'];
      channelType: ChannelType;
      maxTransmissionSeconds: number;
      rfMappedFrequency: string | null;
    }>
  ) =>
    request<{ channel: ChannelWithMeta }>(`/api/channels/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  assignChannelMember: (
    channelId: string,
    payload: { profileId: string; canPublish: boolean; canSubscribe: boolean }
  ) =>
    request<{ channel: ChannelWithMeta }>(
      `/api/channels/${encodeURIComponent(channelId)}/members`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),
  removeChannelMember: (channelId: string, profileId: string) =>
    request<{ channel: ChannelWithMeta }>(
      `/api/channels/${encodeURIComponent(channelId)}/members/${encodeURIComponent(profileId)}`,
      { method: 'DELETE' }
    ),

  getDevices: () => request<{ devices: DeviceRecord[] }>('/api/devices'),
  createDevice: (payload: {
    label: string;
    platform: DevicePlatform;
    hardwareIdentifier: string;
    profileId?: string | null;
    siteId?: string | null;
    firmwareVersion?: string | null;
  }) =>
    request<{ device: DeviceRecord }>('/api/devices', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  revokeDevice: (id: string) =>
    request<{ device: DeviceRecord }>(`/api/devices/${encodeURIComponent(id)}/revoke`, {
      method: 'PATCH',
    }),

  getPttState: () =>
    request<{
      floors: ActiveFloorLock[];
      events: PttEvent[];
      livekitConfigured: boolean;
    }>('/api/ptt/state'),
  acquirePtt: (channelId: string, preempt = false) =>
    request<{ floor: ActiveFloorLock }>('/api/ptt/acquire', {
      method: 'POST',
      body: JSON.stringify({ channelId, preempt }),
    }),
  releasePtt: (channelId: string) =>
    request<{ released: boolean }>('/api/ptt/release', {
      method: 'POST',
      body: JSON.stringify({ channelId }),
    }),
  requestLiveKitToken: (channelId: string) =>
    request<LiveKitTokenResponse>('/api/ptt/token', {
      method: 'POST',
      body: JSON.stringify({ channelId }),
    }),

  getEmergencies: () => request<{ alerts: EmergencyAlert[] }>('/api/emergencies'),
  createEmergency: (payload: {
    channelId: string | null;
    message: string;
    locationNote?: string | null;
  }) =>
    request<{ alert: EmergencyAlert }>('/api/emergencies', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateEmergency: (
    id: string,
    status: 'acknowledged' | 'resolved',
    resolutionNote?: string
  ) =>
    request<{ alert: EmergencyAlert }>(
      `/api/emergencies/${encodeURIComponent(id)}/resolve`,
      {
        method: 'PATCH',
        body: JSON.stringify({ status, resolutionNote }),
      }
    ),

  getGateways: () => request<{ gateways: RadioGateway[] }>('/api/gateways'),
  createGateway: (payload: {
    name: string;
    siteId: string;
    protocol: GatewayProtocol;
    vendorModel?: string | null;
    endpointUri?: string | null;
    mappedChannelId?: string | null;
    rfFrequencyLabel?: string | null;
    note?: string;
  }) =>
    request<{ gateway: RadioGateway }>('/api/gateways', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  testGatewayPtt: (id: string) =>
    request<{ accepted: boolean; reason: string }>(
      `/api/gateways/${encodeURIComponent(id)}/test-ptt`,
      { method: 'POST' }
    ),

  getAuditLogs: () => request<{ logs: AuditLog[] }>('/api/audit-logs'),
};

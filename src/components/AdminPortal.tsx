import React, { useEffect, useState, useCallback } from 'react';
import {
  LayoutDashboard,
  Users,
  Radio,
  Cpu,
  ShieldAlert,
  FileText,
  Settings,
  LogOut,
  Plus,
  Search,
  Check,
  Ban,
  RefreshCw,
  Archive,
  Menu,
  X,
  UserPlus,
  Trash2,
} from 'lucide-react';
import { api, ApiError, type PersonnelRecord } from '../lib/api';
import type { ConnectionState } from '../lib/useRealtime';
import { PROTOCOL_LABELS } from '../lib/rfAdapter';
import { getSupabaseConfig } from '../lib/supabase';
import type {
  ActiveFloorLock,
  AppRole,
  AuditLog,
  ChannelType,
  ChannelWithMeta,
  DashboardSummary,
  DevicePlatform,
  DeviceRecord,
  EmergencyAlert,
  GatewayProtocol,
  Profile,
  RadioGateway,
  Site,
  SystemStatus,
} from '../shared/types';
import { ConfirmDialog } from './ConfirmDialog';

type AdminSection =
  | 'overview'
  | 'personnel'
  | 'channels'
  | 'gateways'
  | 'emergencies'
  | 'audit'
  | 'setup';

interface AdminPortalProps {
  profile: Profile;
  sites: Site[];
  systemStatus: SystemStatus;
  connectionState: ConnectionState;
  activeFloors: Record<string, ActiveFloorLock | null>;
  refreshTick: number;
  onOpenRadio: () => void;
  onLogout: () => void;
  onDataMutated: () => void;
}

const CHANNEL_TYPES: ChannelType[] = [
  'general',
  'engineering',
  'safety',
  'security',
  'logistics',
  'emergency',
  'private',
];

const PROTOCOLS: GatewayProtocol[] = [
  'dmr_tier2',
  'dmr_tier3',
  'p25',
  'tetra',
  'lora_mesh',
  'analog_roip',
];

export function AdminPortal({
  profile,
  sites,
  systemStatus,
  connectionState,
  activeFloors,
  refreshTick,
  onOpenRadio,
  onLogout,
  onDataMutated,
}: AdminPortalProps) {
  const isAdmin = profile.roleKey === 'super_admin' || profile.roleKey === 'site_admin';
  const isSuper = profile.roleKey === 'super_admin';

  const [section, setSection] = useState<AdminSection>('overview');
  const [sidebarOpen, setSidebarOpen] = useState(false);

  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [personnel, setPersonnel] = useState<PersonnelRecord[]>([]);
  const [channels, setChannels] = useState<ChannelWithMeta[]>([]);
  const [devices, setDevices] = useState<DeviceRecord[]>([]);
  const [gateways, setGateways] = useState<RadioGateway[]>([]);
  const [emergencies, setEmergencies] = useState<EmergencyAlert[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [bannerSuccess, setBannerSuccess] = useState<string | null>(null);

  // Personnel filters & role editor
  const [personnelSearch, setPersonnelSearch] = useState('');
  const [personnelStatusFilter, setPersonnelStatusFilter] = useState<string>('all');
  const [selectedPerson, setSelectedPerson] = useState<PersonnelRecord | null>(null);
  const [editRole, setEditRole] = useState<AppRole>('worker');
  const [editPrimarySite, setEditPrimarySite] = useState<string>('');
  const [editAssignedSites, setEditAssignedSites] = useState<string[]>([]);

  // Channel create & member management
  const [showCreateChannel, setShowCreateChannel] = useState(false);
  const [chName, setChName] = useState('');
  const [chCode, setChCode] = useState('');
  const [chDesc, setChDesc] = useState('');
  const [chSiteId, setChSiteId] = useState(sites[0]?.id ?? '');
  const [chType, setChType] = useState<ChannelType>('general');
  const [chMaxSec, setChMaxSec] = useState(45);
  const [manageMembersChannel, setManageMembersChannel] = useState<ChannelWithMeta | null>(null);
  const [memberPickId, setMemberPickId] = useState('');
  const [memberCanPublish, setMemberCanPublish] = useState(true);

  // Device create
  const [showCreateDevice, setShowCreateDevice] = useState(false);
  const [devLabel, setDevLabel] = useState('');
  const [devPlatform, setDevPlatform] = useState<DevicePlatform>('android');
  const [devHwId, setDevHwId] = useState('');
  const [devProfileId, setDevProfileId] = useState('');

  // Gateway create
  const [showCreateGateway, setShowCreateGateway] = useState(false);
  const [gwName, setGwName] = useState('');
  const [gwProtocol, setGwProtocol] = useState<GatewayProtocol>('dmr_tier2');
  const [gwSiteId, setGwSiteId] = useState(sites[0]?.id ?? '');
  const [gwChannelId, setGwChannelId] = useState('');
  const [gwFreq, setGwFreq] = useState('');

  // Audit search
  const [auditSearch, setAuditSearch] = useState('');

  // Confirm dialog
  const [confirmState, setConfirmState] = useState<{
    open: boolean;
    title: string;
    description: string;
    confirmLabel: string;
    destructive?: boolean;
    onConfirm: () => Promise<void>;
  } | null>(null);

  const loadAll = useCallback(async () => {
    try {
      const [sumRes, pRes, cRes, dRes, gRes, eRes] = await Promise.all([
        api.getSummary(),
        api.getPersonnel(),
        api.getChannels(true),
        api.getDevices(),
        api.getGateways(),
        api.getEmergencies(),
      ]);
      setSummary(sumRes);
      setPersonnel(pRes.personnel);
      setChannels(cRes.channels);
      setDevices(dRes.devices);
      setGateways(gRes.gateways);
      setEmergencies(eRes.alerts);
      if (isAdmin) {
        const aRes = await api.getAuditLogs();
        setAuditLogs(aRes.logs);
      }
      setBannerError(null);
    } catch (err) {
      setBannerError(err instanceof ApiError ? err.message : 'Failed to load workspace data.');
    } finally {
      setLoading(false);
    }
  }, [isAdmin]);

  useEffect(() => {
    loadAll();
  }, [loadAll, refreshTick]);

  const notify = (msg: string) => {
    setBannerSuccess(msg);
    setBannerError(null);
    setTimeout(() => setBannerSuccess(null), 4000);
  };

  const handleStatusChange = async (
    person: PersonnelRecord,
    status: Profile['status'],
    reason?: string
  ) => {
    try {
      await api.updatePersonnelStatus(person.id, status, reason);
      notify(`${person.fullName} marked as ${status}.`);
      await loadAll();
      onDataMutated();
    } catch (err) {
      setBannerError(err instanceof ApiError ? err.message : 'Update failed.');
    }
  };

  const openRoleEditor = (person: PersonnelRecord) => {
    setSelectedPerson(person);
    setEditRole(person.roleKey);
    setEditPrimarySite(person.primarySiteId);
    setEditAssignedSites(person.assignedSiteIds);
  };

  const handleSaveRole = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedPerson) return;
    const assigned = editAssignedSites.includes(editPrimarySite)
      ? editAssignedSites
      : [...editAssignedSites, editPrimarySite];
    try {
      await api.updatePersonnelRole(selectedPerson.id, {
        roleKey: editRole,
        primarySiteId: editPrimarySite,
        assignedSiteIds: assigned,
      });
      notify(`Updated role & site assignment for ${selectedPerson.fullName}.`);
      setSelectedPerson(null);
      await loadAll();
      onDataMutated();
    } catch (err) {
      setBannerError(err instanceof ApiError ? err.message : 'Role update failed.');
    }
  };

  const handleCreateChannel = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.createChannel({
        name: chName.trim(),
        code: chCode.trim(),
        description: chDesc.trim(),
        siteId: chSiteId || sites[0]?.id,
        channelType: chType,
        maxTransmissionSeconds: Number(chMaxSec),
      });
      setShowCreateChannel(false);
      setChName('');
      setChCode('');
      setChDesc('');
      notify('Radio channel created.');
      await loadAll();
      onDataMutated();
    } catch (err) {
      setBannerError(err instanceof ApiError ? err.message : 'Channel creation failed.');
    }
  };

  const handleAssignMember = async () => {
    if (!manageMembersChannel || !memberPickId) return;
    try {
      const res = await api.assignChannelMember(manageMembersChannel.id, {
        profileId: memberPickId,
        canPublish: memberCanPublish,
        canSubscribe: true,
      });
      setManageMembersChannel(res.channel);
      setMemberPickId('');
      await loadAll();
      onDataMutated();
    } catch (err) {
      setBannerError(err instanceof ApiError ? err.message : 'Failed to add member.');
    }
  };

  const handleRemoveMember = async (channelId: string, profileId: string) => {
    try {
      const res = await api.removeChannelMember(channelId, profileId);
      setManageMembersChannel(res.channel);
      await loadAll();
      onDataMutated();
    } catch (err) {
      setBannerError(err instanceof ApiError ? err.message : 'Failed to remove member.');
    }
  };

  const handleCreateDevice = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.createDevice({
        label: devLabel.trim(),
        platform: devPlatform,
        hardwareIdentifier: devHwId.trim(),
        profileId: devProfileId || null,
        siteId: sites[0]?.id ?? null,
      });
      setShowCreateDevice(false);
      setDevLabel('');
      setDevHwId('');
      setDevProfileId('');
      notify('Device registered.');
      await loadAll();
    } catch (err) {
      setBannerError(err instanceof ApiError ? err.message : 'Device registration failed.');
    }
  };

  const handleCreateGateway = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.createGateway({
        name: gwName.trim(),
        siteId: gwSiteId || sites[0]?.id,
        protocol: gwProtocol,
        mappedChannelId: gwChannelId || null,
        rfFrequencyLabel: gwFreq.trim() || null,
      });
      setShowCreateGateway(false);
      setGwName('');
      setGwFreq('');
      notify('RF gateway adapter entry registered (hardware pending).');
      await loadAll();
    } catch (err) {
      setBannerError(err instanceof ApiError ? err.message : 'Gateway registration failed.');
    }
  };

  const handleEmergencyAction = async (
    alert: EmergencyAlert,
    status: 'acknowledged' | 'resolved'
  ) => {
    try {
      await api.updateEmergency(alert.id, status);
      notify(`Emergency alert marked ${status}.`);
      await loadAll();
      onDataMutated();
    } catch (err) {
      setBannerError(err instanceof ApiError ? err.message : 'Failed to update alert.');
    }
  };

  const filteredPersonnel = personnel.filter((p) => {
    const q = personnelSearch.trim().toLowerCase();
    const matchesSearch =
      !q ||
      p.fullName.toLowerCase().includes(q) ||
      p.email.toLowerCase().includes(q) ||
      p.employeeId.toLowerCase().includes(q) ||
      p.companyName.toLowerCase().includes(q);
    const matchesStatus =
      personnelStatusFilter === 'all' || p.status === personnelStatusFilter;
    return matchesSearch && matchesStatus;
  });

  const filteredAudit = auditLogs.filter((l) => {
    const q = auditSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      l.action.toLowerCase().includes(q) ||
      (l.actorEmail || '').toLowerCase().includes(q) ||
      (l.actorName || '').toLowerCase().includes(q) ||
      l.targetType.toLowerCase().includes(q)
    );
  });

  const navItems: Array<{ id: AdminSection; label: string; icon: typeof LayoutDashboard; show: boolean }> = [
    { id: 'overview', label: 'Overview', icon: LayoutDashboard, show: true },
    { id: 'personnel', label: 'Personnel', icon: Users, show: true },
    { id: 'channels', label: 'Channels', icon: Radio, show: true },
    { id: 'gateways', label: 'Devices & RF', icon: Cpu, show: true },
    { id: 'emergencies', label: 'Emergencies', icon: ShieldAlert, show: true },
    { id: 'audit', label: 'Audit Logs', icon: FileText, show: isAdmin },
    { id: 'setup', label: 'Integrations', icon: Settings, show: isAdmin },
  ];

  const liveFloorList = Object.values(activeFloors).filter(
    (x): x is ActiveFloorLock => x !== null
  );
  const supabaseEnv = getSupabaseConfig();

  return (
    <div className="flex min-h-screen bg-[#07101d] text-slate-100">
      {/* Sidebar Drawer Backdrop (mobile) */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/60 lg:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {/* Command Navigation Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-50 flex w-64 flex-col border-r border-slate-800/80 bg-[#091323] transition-transform duration-200 lg:static lg:translate-x-0 ${
          sidebarOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="flex h-16 items-center justify-between border-b border-slate-800/80 px-5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-blue-600 text-white">
              <Radio className="h-4 w-4" />
            </div>
            <span className="font-display text-sm font-bold tracking-wide text-white">
              SIMONE RADIO
            </span>
          </div>
          <button
            type="button"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 lg:hidden"
            onClick={() => setSidebarOpen(false)}
            aria-label="Close navigation"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <nav className="flex-1 space-y-1 p-3">
          {navItems
            .filter((item) => item.show)
            .map((item) => {
              const Icon = item.icon;
              const active = section === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setSection(item.id);
                    setSidebarOpen(false);
                  }}
                  className={`flex min-h-[42px] w-full items-center justify-between rounded-lg px-3.5 text-sm font-medium transition-colors ${
                    active
                      ? 'bg-blue-600/20 text-white'
                      : 'text-slate-400 hover:bg-slate-800/50 hover:text-slate-100'
                  }`}
                >
                  <span className="flex items-center gap-3">
                    <Icon className={`h-4 w-4 ${active ? 'text-blue-400' : ''}`} />
                    {item.label}
                  </span>
                  {item.id === 'personnel' && (summary?.pendingApprovals ?? 0) > 0 && (
                    <span className="font-mono text-xs text-amber-400 tabular-nums">
                      {summary?.pendingApprovals}
                    </span>
                  )}
                  {item.id === 'emergencies' && (summary?.openEmergencies ?? 0) > 0 && (
                    <span className="font-mono text-xs text-red-400 tabular-nums">
                      {summary?.openEmergencies}
                    </span>
                  )}
                </button>
              );
            })}
        </nav>

        <div className="space-y-2 border-t border-slate-800/80 p-3">
          <button
            type="button"
            onClick={onOpenRadio}
            className="flex min-h-[42px] w-full items-center justify-center gap-2 rounded-lg bg-blue-600 px-3 text-sm font-semibold text-white transition-colors hover:bg-blue-500"
          >
            <Radio className="h-4 w-4" />
            Open PTT Radio
          </button>
          <div className="px-2 pt-1 text-xs">
            <p className="truncate font-semibold text-slate-200">{profile.fullName}</p>
            <p className="truncate text-slate-400 capitalize">
              {profile.roleKey.replace('_', ' ')} · {profile.employeeId}
            </p>
          </div>
          <button
            type="button"
            onClick={onLogout}
            className="flex min-h-[38px] w-full items-center gap-2 rounded-lg px-2 text-xs font-medium text-slate-400 transition-colors hover:bg-slate-800 hover:text-slate-100"
          >
            <LogOut className="h-3.5 w-3.5" />
            Sign Out
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 flex h-16 items-center justify-between gap-4 border-b border-slate-800/80 bg-[#091323]/95 px-4 backdrop-blur-md lg:px-8">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setSidebarOpen(true)}
              className="rounded-lg p-2 text-slate-300 hover:bg-slate-800 lg:hidden"
              aria-label="Open menu"
            >
              <Menu className="h-5 w-5" />
            </button>
            <h1 className="font-display text-lg font-bold text-white capitalize">
              {section === 'gateways'
                ? 'Devices & RF Gateways'
                : section === 'setup'
                  ? 'Integrations & Setup'
                  : section}
            </h1>
          </div>

          <div className="flex items-center gap-4 text-xs">
            <span
              className={`font-medium ${
                connectionState === 'connected' ? 'text-emerald-400' : 'text-amber-400'
              }`}
            >
              Realtime: {connectionState}
            </span>
            <button
              type="button"
              onClick={loadAll}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-slate-700 bg-[#0f1f36] px-3 font-medium text-slate-200 transition-colors hover:bg-[#142947]"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Refresh
            </button>
          </div>
        </header>

        <main className="mx-auto w-full max-w-[1400px] flex-1 p-4 sm:p-6 lg:p-8">
          {bannerError && (
            <div className="mb-5 rounded-lg border border-red-500/40 bg-red-950/40 px-4 py-3 text-sm text-red-200">
              {bannerError}
            </div>
          )}
          {bannerSuccess && (
            <div className="mb-5 rounded-lg border border-emerald-500/40 bg-emerald-950/40 px-4 py-3 text-sm text-emerald-200">
              {bannerSuccess}
            </div>
          )}

          {loading ? (
            <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
              {Array.from({ length: 8 }).map((_, idx) => (
                <div
                  key={idx}
                  className="h-24 animate-pulse rounded-xl border border-slate-800 bg-[#0c1829]"
                />
              ))}
            </div>
          ) : null}

          {/* ---------------- OVERVIEW ---------------- */}
          {!loading && section === 'overview' && summary && (
            <div className="space-y-8">
              <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
                {[
                  { label: 'Total Personnel', value: summary.totalPersonnel, tone: 'text-white' },
                  { label: 'Approved Personnel', value: summary.approvedPersonnel, tone: 'text-emerald-400' },
                  { label: 'Pending Approvals', value: summary.pendingApprovals, tone: 'text-amber-400' },
                  { label: 'Suspended Accounts', value: summary.suspendedAccounts, tone: 'text-red-400' },
                  { label: 'Online Users', value: summary.onlineUsers, tone: 'text-sky-400' },
                  { label: 'Active Channels', value: summary.activeChannels, tone: 'text-white' },
                  { label: 'Active Transmissions', value: liveFloorList.length, tone: 'text-blue-400' },
                  { label: 'Open Emergencies', value: summary.openEmergencies, tone: summary.openEmergencies > 0 ? 'text-red-400' : 'text-slate-300' },
                ].map((kpi) => (
                  <div
                    key={kpi.label}
                    className="rounded-xl border border-slate-800/90 bg-[#0b1628] p-5"
                  >
                    <p className="text-xs font-medium text-slate-400">{kpi.label}</p>
                    <p
                      className={`mt-2 font-mono text-3xl font-semibold tabular-nums ${kpi.tone}`}
                    >
                      {kpi.value}
                    </p>
                  </div>
                ))}
              </div>

              <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
                {/* Site Feature Card */}
                <div className="overflow-hidden rounded-xl border border-slate-800/90 bg-[#0b1628] lg:col-span-5">
                  <div className="relative h-48">
                    <img
                      src="/src/assets/images/site_sector_alpha_1798801174167.jpg"
                      alt="Active construction infrastructure site at twilight"
                      referrerPolicy="no-referrer"
                      className="h-full w-full object-cover"
                    />
                    <div className="absolute inset-0 bg-gradient-to-t from-[#0b1628] via-[#0b1628]/40 to-transparent" />
                    <div className="absolute bottom-4 left-5 right-5">
                      <p className="text-xs font-medium text-sky-400">
                        Multi-Site Operations
                      </p>
                      <h2 className="mt-1 font-display text-xl font-bold text-white">
                        {sites.length} Active Construction Sites
                      </h2>
                    </div>
                  </div>
                  <ul className="divide-y divide-slate-800/70">
                    {sites.map((site) => (
                      <li
                        key={site.id}
                        className="flex items-center justify-between px-5 py-3 text-sm"
                      >
                        <div>
                          <p className="font-medium text-slate-100">{site.name}</p>
                          <p className="text-xs text-slate-400">{site.location}</p>
                        </div>
                        <span className="font-mono text-xs text-slate-400">
                          {site.code}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>

                {/* Live Transmissions + Recent Activity */}
                <div className="space-y-6 lg:col-span-7">
                  <div className="rounded-xl border border-slate-800/90 bg-[#0b1628] p-5">
                    <div className="flex items-center justify-between border-b border-slate-800/80 pb-3">
                      <h2 className="font-display text-base font-semibold text-white">
                        Live Channel Transmissions
                      </h2>
                      <span className="font-mono text-xs text-slate-400 tabular-nums">
                        {liveFloorList.length} active
                      </span>
                    </div>
                    {liveFloorList.length === 0 ? (
                      <p className="py-6 text-sm text-slate-400">
                        All radio channels are currently clear.
                      </p>
                    ) : (
                      <ul className="divide-y divide-slate-800/60">
                        {liveFloorList.map((fl) => {
                          const chName =
                            channels.find((c) => c.id === fl.channelId)?.name ??
                            fl.channelId;
                          return (
                            <li
                              key={fl.sessionId}
                              className="flex items-center justify-between py-3 text-sm"
                            >
                              <div>
                                <p className="font-medium text-white">{chName}</p>
                                <p className="text-xs text-slate-400">
                                  Speaker: {fl.speakerName} ({fl.speakerEmployeeId})
                                </p>
                              </div>
                              <span className="font-mono text-xs text-sky-400">
                                {fl.transport}
                              </span>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>

                  {isAdmin && (
                    <div className="rounded-xl border border-slate-800/90 bg-[#0b1628] p-5">
                      <div className="flex items-center justify-between border-b border-slate-800/80 pb-3">
                        <h2 className="font-display text-base font-semibold text-white">
                          Recent Security Activity
                        </h2>
                        <button
                          type="button"
                          onClick={() => setSection('audit')}
                          className="text-xs font-medium text-sky-400 hover:underline"
                        >
                          View all
                        </button>
                      </div>
                      {summary.recentActivity.length === 0 ? (
                        <p className="py-6 text-sm text-slate-400">
                          No recent events recorded.
                        </p>
                      ) : (
                        <ul className="divide-y divide-slate-800/60">
                          {summary.recentActivity.slice(0, 6).map((log) => (
                            <li
                              key={log.id}
                              className="flex items-center justify-between gap-4 py-2.5 text-xs"
                            >
                              <div className="min-w-0">
                                <span className="font-mono text-slate-200">
                                  {log.action}
                                </span>
                                <span className="mx-2 text-slate-600">·</span>
                                <span className="text-slate-400">
                                  {log.actorName || log.actorEmail || 'System'}
                                </span>
                              </div>
                              <span className="shrink-0 font-mono text-slate-500 tabular-nums">
                                {new Date(log.createdAt).toLocaleTimeString([], {
                                  hour: '2-digit',
                                  minute: '2-digit',
                                })}
                              </span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* ---------------- PERSONNEL ---------------- */}
          {!loading && section === 'personnel' && (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="relative flex-1 min-w-[240px] max-w-md">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
                  <input
                    type="text"
                    value={personnelSearch}
                    onChange={(e) => setPersonnelSearch(e.target.value)}
                    placeholder="Search name, email, employee ID, or company..."
                    className="min-h-[42px] w-full rounded-lg border border-slate-700/80 bg-[#0b1628] pl-9 pr-3 text-sm text-slate-100 placeholder-slate-500 focus:border-blue-500 focus:outline-none"
                  />
                </div>

                <div className="flex flex-wrap gap-1 rounded-lg border border-slate-800 bg-[#0b1628] p-1">
                  {(['all', 'pending', 'approved', 'suspended', 'revoked'] as const).map(
                    (st) => (
                      <button
                        key={st}
                        type="button"
                        onClick={() => setPersonnelStatusFilter(st)}
                        className={`min-h-[34px] rounded-md px-3 text-xs font-medium capitalize transition-colors ${
                          personnelStatusFilter === st
                            ? 'bg-blue-600 text-white'
                            : 'text-slate-400 hover:text-slate-100'
                        }`}
                      >
                        {st}
                      </button>
                    )
                  )}
                </div>
              </div>

              <div className="overflow-x-auto rounded-xl border border-slate-800/90 bg-[#0b1628]">
                <table className="w-full min-w-[780px] text-left text-sm">
                  <thead className="border-b border-slate-800 text-xs text-slate-400">
                    <tr>
                      <th className="px-4 py-3 font-medium">Employee</th>
                      <th className="px-4 py-3 font-medium">Company &amp; Site</th>
                      <th className="px-4 py-3 font-medium">Role</th>
                      <th className="px-4 py-3 font-medium">Status</th>
                      <th className="px-4 py-3 font-medium">Presence</th>
                      {isAdmin && (
                        <th className="px-4 py-3 text-right font-medium">Actions</th>
                      )}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {filteredPersonnel.length === 0 ? (
                      <tr>
                        <td
                          colSpan={6}
                          className="px-4 py-10 text-center text-sm text-slate-400"
                        >
                          No personnel match the current filter. New registrations will
                          appear here pending administrator approval.
                        </td>
                      </tr>
                    ) : (
                      filteredPersonnel.map((p) => {
                        const siteName =
                          sites.find((s) => s.id === p.primarySiteId)?.name ?? '—';
                        return (
                          <tr
                            key={p.id}
                            className="transition-colors hover:bg-slate-800/30"
                          >
                            <td className="px-4 py-3">
                              <p className="font-medium text-slate-100">{p.fullName}</p>
                              <p className="font-mono text-xs text-slate-400">
                                {p.employeeId} · {p.email}
                              </p>
                            </td>
                            <td className="px-4 py-3">
                              <p className="text-slate-200">{p.companyName}</p>
                              <p className="text-xs text-slate-400">{siteName}</p>
                            </td>
                            <td className="px-4 py-3 capitalize text-slate-200">
                              {p.roleKey.replace('_', ' ')}
                            </td>
                            <td className="px-4 py-3">
                              <span
                                className={`text-xs font-semibold capitalize ${
                                  p.status === 'approved'
                                    ? 'text-emerald-400'
                                    : p.status === 'pending'
                                      ? 'text-amber-400'
                                      : 'text-red-400'
                                }`}
                              >
                                {p.status}
                              </span>
                            </td>
                            <td className="px-4 py-3 text-xs">
                              <span
                                className={
                                  p.online ? 'text-emerald-400' : 'text-slate-500'
                                }
                              >
                                {p.online ? 'Online' : 'Offline'}
                              </span>
                            </td>
                            {isAdmin && (
                              <td className="px-4 py-3 text-right">
                                <div className="inline-flex items-center gap-2">
                                  {p.status === 'pending' && p.id !== profile.id && (
                                    <>
                                      <button
                                        type="button"
                                        onClick={() => handleStatusChange(p, 'approved')}
                                        className="inline-flex min-h-[34px] items-center gap-1 rounded-md bg-emerald-600 px-2.5 text-xs font-medium text-white hover:bg-emerald-500"
                                      >
                                        <Check className="h-3.5 w-3.5" />
                                        Approve
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setConfirmState({
                                            open: true,
                                            title: 'Reject Registration',
                                            description: `Revoke access request for ${p.fullName}? They will not be able to access any radio channels.`,
                                            confirmLabel: 'Reject & Revoke',
                                            destructive: true,
                                            onConfirm: async () => {
                                              await handleStatusChange(
                                                p,
                                                'revoked',
                                                'Registration rejected by admin'
                                              );
                                              setConfirmState(null);
                                            },
                                          })
                                        }
                                        className="inline-flex min-h-[34px] items-center gap-1 rounded-md border border-red-500/40 px-2.5 text-xs font-medium text-red-300 hover:bg-red-600/20"
                                      >
                                        Reject
                                      </button>
                                    </>
                                  )}
                                  {p.id !== profile.id && (
                                    <button
                                      type="button"
                                      onClick={() => openRoleEditor(p)}
                                      className="inline-flex min-h-[34px] items-center rounded-md border border-slate-700 px-2.5 text-xs font-medium text-slate-200 hover:bg-slate-800"
                                    >
                                      Role / Site
                                    </button>
                                  )}
                                  {p.status === 'approved' && p.id !== profile.id && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setConfirmState({
                                          open: true,
                                          title: 'Suspend Account',
                                          description: `Immediately terminate active sessions and block ${p.fullName} from all PTT channels?`,
                                          confirmLabel: 'Suspend User',
                                          destructive: true,
                                          onConfirm: async () => {
                                            await handleStatusChange(
                                              p,
                                              'suspended',
                                              'Suspended by administrator'
                                            );
                                            setConfirmState(null);
                                          },
                                        })
                                      }
                                      className="inline-flex min-h-[34px] items-center gap-1 rounded-md border border-slate-700 px-2.5 text-xs font-medium text-amber-300 hover:bg-slate-800"
                                    >
                                      <Ban className="h-3.5 w-3.5" />
                                      Suspend
                                    </button>
                                  )}
                                  {(p.status === 'suspended' ||
                                    p.status === 'revoked' ||
                                    p.status === 'deactivated') &&
                                    p.id !== profile.id && (
                                      <button
                                        type="button"
                                        onClick={() => handleStatusChange(p, 'approved')}
                                        className="inline-flex min-h-[34px] items-center rounded-md border border-emerald-500/40 px-2.5 text-xs font-medium text-emerald-300 hover:bg-emerald-600/20"
                                      >
                                        Reactivate
                                      </button>
                                    )}
                                </div>
                              </td>
                            )}
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* ---------------- CHANNELS ---------------- */}
          {!loading && section === 'channels' && (
            <div className="space-y-5">
              <div className="flex items-center justify-between gap-4">
                <p className="text-sm text-slate-400">
                  Manage multi-site radio channels, authorized memberships, and transmission limits.
                </p>
                {isAdmin && (
                  <button
                    type="button"
                    onClick={() => setShowCreateChannel((v) => !v)}
                    className="inline-flex min-h-[40px] shrink-0 items-center gap-2 rounded-lg bg-blue-600 px-4 text-sm font-semibold text-white hover:bg-blue-500"
                  >
                    <Plus className="h-4 w-4" />
                    New Channel
                  </button>
                )}
              </div>

              {showCreateChannel && (
                <form
                  onSubmit={handleCreateChannel}
                  className="grid grid-cols-1 gap-4 rounded-xl border border-slate-700/80 bg-[#0d1a2d] p-5 md:grid-cols-3"
                >
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-300">
                      Channel Name
                    </label>
                    <input
                      required
                      value={chName}
                      onChange={(e) => setChName(e.target.value)}
                      placeholder="CH 05 — Crane Rigging"
                      className="min-h-[40px] w-full rounded-lg border border-slate-700 bg-[#07101d] px-3 text-sm text-slate-100 focus:border-blue-500 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-300">
                      Code
                    </label>
                    <input
                      required
                      value={chCode}
                      onChange={(e) => setChCode(e.target.value)}
                      placeholder="CRN-05"
                      className="min-h-[40px] w-full rounded-lg border border-slate-700 bg-[#07101d] px-3 font-mono text-sm text-slate-100 focus:border-blue-500 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-300">
                      Site
                    </label>
                    <select
                      value={chSiteId}
                      onChange={(e) => setChSiteId(e.target.value)}
                      className="min-h-[40px] w-full rounded-lg border border-slate-700 bg-[#07101d] px-3 text-sm text-slate-100 focus:border-blue-500 focus:outline-none"
                    >
                      {sites.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-300">
                      Channel Type
                    </label>
                    <select
                      value={chType}
                      onChange={(e) => setChType(e.target.value as ChannelType)}
                      className="min-h-[40px] w-full rounded-lg border border-slate-700 bg-[#07101d] px-3 text-sm capitalize text-slate-100 focus:border-blue-500 focus:outline-none"
                    >
                      {CHANNEL_TYPES.map((t) => (
                        <option key={t} value={t}>
                          {t}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-300">
                      Max TX Seconds
                    </label>
                    <input
                      type="number"
                      min={5}
                      max={180}
                      value={chMaxSec}
                      onChange={(e) => setChMaxSec(Number(e.target.value))}
                      className="min-h-[40px] w-full rounded-lg border border-slate-700 bg-[#07101d] px-3 font-mono text-sm text-slate-100 focus:border-blue-500 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-300">
                      Description
                    </label>
                    <input
                      value={chDesc}
                      onChange={(e) => setChDesc(e.target.value)}
                      placeholder="Purpose and operating team"
                      className="min-h-[40px] w-full rounded-lg border border-slate-700 bg-[#07101d] px-3 text-sm text-slate-100 focus:border-blue-500 focus:outline-none"
                    />
                  </div>
                  <div className="flex justify-end gap-2 md:col-span-3">
                    <button
                      type="button"
                      onClick={() => setShowCreateChannel(false)}
                      className="min-h-[38px] rounded-lg border border-slate-700 px-4 text-sm text-slate-300 hover:bg-slate-800"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className="min-h-[38px] rounded-lg bg-blue-600 px-4 text-sm font-semibold text-white hover:bg-blue-500"
                    >
                      Create Channel
                    </button>
                  </div>
                </form>
              )}

              <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
                {channels.map((ch) => {
                  const siteName = sites.find((s) => s.id === ch.siteId)?.name ?? '—';
                  const floor = activeFloors[ch.id];
                  return (
                    <div
                      key={ch.id}
                      className="flex flex-col justify-between rounded-xl border border-slate-800/90 bg-[#0b1628] p-5"
                    >
                      <div>
                        <div className="flex items-start justify-between gap-2">
                          <span className="font-mono text-xs text-sky-400">
                            {ch.code} · {ch.channelType}
                          </span>
                          <span
                            className={`text-xs font-medium capitalize ${
                              ch.status === 'active'
                                ? 'text-emerald-400'
                                : 'text-slate-500'
                            }`}
                          >
                            {ch.status}
                          </span>
                        </div>
                        <h3 className="mt-1.5 font-display text-lg font-semibold text-white">
                          {ch.name}
                        </h3>
                        <p className="mt-1 text-xs text-slate-400">{ch.description}</p>
                        <div className="mt-4 flex flex-wrap items-center gap-2 text-xs text-slate-400">
                          <span>{siteName}</span>
                          <span aria-hidden="true">·</span>
                          <span className="tabular-nums">{ch.memberCount} members</span>
                          <span aria-hidden="true">·</span>
                          <span className="tabular-nums">{ch.maxTransmissionSeconds}s max</span>
                        </div>
                        {floor && (
                          <p className="mt-2 text-xs font-medium text-sky-300">
                            Live speaker: {floor.speakerName}
                          </p>
                        )}
                      </div>

                      {isAdmin && (
                        <div className="mt-5 flex items-center justify-between border-t border-slate-800/70 pt-3.5">
                          <button
                            type="button"
                            onClick={() => setManageMembersChannel(ch)}
                            className="inline-flex min-h-[34px] items-center gap-1.5 text-xs font-semibold text-sky-400 hover:text-sky-300"
                          >
                            <UserPlus className="h-3.5 w-3.5" />
                            Manage Members
                          </button>
                          {ch.status !== 'archived' && (
                            <button
                              type="button"
                              onClick={() =>
                                setConfirmState({
                                  open: true,
                                  title: 'Archive Channel',
                                  description: `Archive "${ch.name}"? Active transmissions will stop and personnel will no longer access this channel.`,
                                  confirmLabel: 'Archive',
                                  destructive: true,
                                  onConfirm: async () => {
                                    await api.updateChannel(ch.id, { status: 'archived' });
                                    setConfirmState(null);
                                    await loadAll();
                                    onDataMutated();
                                  },
                                })
                              }
                              className="inline-flex min-h-[34px] items-center gap-1 text-xs text-slate-400 hover:text-red-300"
                            >
                              <Archive className="h-3.5 w-3.5" />
                              Archive
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* ---------------- DEVICES & RF GATEWAYS ---------------- */}
          {!loading && section === 'gateways' && (
            <div className="space-y-8">
              <div className="rounded-xl border border-amber-500/35 bg-amber-950/25 p-5 text-sm text-amber-100">
                <p className="font-semibold">
                  Offline RF Radio Reality &amp; Hardware Integration Status
                </p>
                <p className="mt-1.5 text-xs leading-relaxed text-amber-200/90">
                  Ordinary smartphone hardware cannot transmit 2–3 km off-grid RF radio
                  signals without internet. The entries below represent adapter-based
                  interfaces for future compatible DMR, P25, TETRA, LoRa Mesh, or RoIP
                  repeater gateways. No fake RF communication is simulated.
                </p>
              </div>

              {/* RF Gateways */}
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <h2 className="font-display text-lg font-semibold text-white">
                    RF Gateway Registry
                  </h2>
                  {isSuper && (
                    <button
                      type="button"
                      onClick={() => setShowCreateGateway((v) => !v)}
                      className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 text-xs font-semibold text-white hover:bg-blue-500"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      Add Gateway Blueprint
                    </button>
                  )}
                </div>

                {showCreateGateway && (
                  <form
                    onSubmit={handleCreateGateway}
                    className="grid grid-cols-1 gap-3 rounded-xl border border-slate-700 bg-[#0d1a2d] p-4 md:grid-cols-4"
                  >
                    <input
                      required
                      value={gwName}
                      onChange={(e) => setGwName(e.target.value)}
                      placeholder="Gateway name"
                      className="min-h-[40px] rounded-lg border border-slate-700 bg-[#07101d] px-3 text-sm text-slate-100"
                    />
                    <select
                      value={gwProtocol}
                      onChange={(e) => setGwProtocol(e.target.value as GatewayProtocol)}
                      className="min-h-[40px] rounded-lg border border-slate-700 bg-[#07101d] px-3 text-sm text-slate-100"
                    >
                      {PROTOCOLS.map((pr) => (
                        <option key={pr} value={pr}>
                          {PROTOCOL_LABELS[pr]}
                        </option>
                      ))}
                    </select>
                    <select
                      value={gwSiteId}
                      onChange={(e) => setGwSiteId(e.target.value)}
                      className="min-h-[40px] rounded-lg border border-slate-700 bg-[#07101d] px-3 text-sm text-slate-100"
                    >
                      {sites.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </select>
                    <select
                      value={gwChannelId}
                      onChange={(e) => setGwChannelId(e.target.value)}
                      className="min-h-[40px] rounded-lg border border-slate-700 bg-[#07101d] px-3 text-sm text-slate-100"
                    >
                      <option value="">Map to channel (optional)</option>
                      {channels
                        .filter((c) => c.status !== 'archived')
                        .map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                    </select>
                    <input
                      value={gwFreq}
                      onChange={(e) => setGwFreq(e.target.value)}
                      placeholder="RF band / frequency label"
                      className="min-h-[40px] rounded-lg border border-slate-700 bg-[#07101d] px-3 text-sm text-slate-100 md:col-span-2"
                    />
                    <div className="flex justify-end gap-2 md:col-span-2">
                      <button
                        type="button"
                        onClick={() => setShowCreateGateway(false)}
                        className="min-h-[40px] rounded-lg border border-slate-700 px-3 text-xs text-slate-300"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        className="min-h-[40px] rounded-lg bg-blue-600 px-4 text-xs font-semibold text-white"
                      >
                        Save Entry
                      </button>
                    </div>
                  </form>
                )}

                <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                  {gateways.map((gw) => (
                    <div
                      key={gw.id}
                      className="rounded-xl border border-slate-800/90 bg-[#0b1628] p-5"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <p className="font-mono text-xs text-slate-400">
                            {PROTOCOL_LABELS[gw.protocol]} · {gw.siteName}
                          </p>
                          <h3 className="mt-1 font-display text-base font-semibold text-white">
                            {gw.name}
                          </h3>
                        </div>
                        <span className="text-xs font-semibold text-amber-400 capitalize">
                          {gw.status}
                        </span>
                      </div>
                      <p className="mt-2 text-xs leading-relaxed text-slate-400">
                        {gw.note}
                      </p>
                      <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-slate-800/70 pt-3 text-xs text-slate-400">
                        <span>Mapped: {gw.mappedChannelName || 'Unassigned'}</span>
                        <span aria-hidden="true">·</span>
                        <span>Band: {gw.rfFrequencyLabel || 'TBD'}</span>
                        <span aria-hidden="true">·</span>
                        <span>Hardware: Not integrated</span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Registered Devices */}
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <h2 className="font-display text-lg font-semibold text-white">
                    Registered Devices
                  </h2>
                  {isAdmin && (
                    <button
                      type="button"
                      onClick={() => setShowCreateDevice((v) => !v)}
                      className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-700 bg-[#0f1f36] px-3.5 text-xs font-semibold text-slate-100 hover:bg-[#142947]"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      Register Device
                    </button>
                  )}
                </div>

                {showCreateDevice && (
                  <form
                    onSubmit={handleCreateDevice}
                    className="grid grid-cols-1 gap-3 rounded-xl border border-slate-700 bg-[#0d1a2d] p-4 md:grid-cols-4"
                  >
                    <input
                      required
                      value={devLabel}
                      onChange={(e) => setDevLabel(e.target.value)}
                      placeholder="Label (e.g. Foreman Tablet #4)"
                      className="min-h-[40px] rounded-lg border border-slate-700 bg-[#07101d] px-3 text-sm text-slate-100"
                    />
                    <select
                      value={devPlatform}
                      onChange={(e) => setDevPlatform(e.target.value as DevicePlatform)}
                      className="min-h-[40px] rounded-lg border border-slate-700 bg-[#07101d] px-3 text-sm text-slate-100"
                    >
                      <option value="android">Android</option>
                      <option value="ios">iOS</option>
                      <option value="web">Web</option>
                      <option value="rf_handset">RF Handset</option>
                      <option value="rf_gateway">RF Gateway</option>
                    </select>
                    <input
                      required
                      value={devHwId}
                      onChange={(e) => setDevHwId(e.target.value)}
                      placeholder="Serial / Hardware ID"
                      className="min-h-[40px] rounded-lg border border-slate-700 bg-[#07101d] px-3 font-mono text-sm text-slate-100"
                    />
                    <select
                      value={devProfileId}
                      onChange={(e) => setDevProfileId(e.target.value)}
                      className="min-h-[40px] rounded-lg border border-slate-700 bg-[#07101d] px-3 text-sm text-slate-100"
                    >
                      <option value="">Unassigned user</option>
                      {personnel.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.fullName} ({p.employeeId})
                        </option>
                      ))}
                    </select>
                    <div className="flex justify-end gap-2 md:col-span-4">
                      <button
                        type="button"
                        onClick={() => setShowCreateDevice(false)}
                        className="min-h-[38px] rounded-lg border border-slate-700 px-3 text-xs text-slate-300"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        className="min-h-[38px] rounded-lg bg-blue-600 px-4 text-xs font-semibold text-white"
                      >
                        Register
                      </button>
                    </div>
                  </form>
                )}

                <div className="overflow-x-auto rounded-xl border border-slate-800/90 bg-[#0b1628]">
                  <table className="w-full min-w-[640px] text-left text-sm">
                    <thead className="border-b border-slate-800 text-xs text-slate-400">
                      <tr>
                        <th className="px-4 py-3 font-medium">Device</th>
                        <th className="px-4 py-3 font-medium">Platform</th>
                        <th className="px-4 py-3 font-medium">Hardware ID</th>
                        <th className="px-4 py-3 font-medium">Status</th>
                        {isAdmin && (
                          <th className="px-4 py-3 text-right font-medium">Action</th>
                        )}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/60">
                      {devices.length === 0 ? (
                        <tr>
                          <td
                            colSpan={5}
                            className="px-4 py-8 text-center text-sm text-slate-400"
                          >
                            No hardware devices registered yet.
                          </td>
                        </tr>
                      ) : (
                        devices.map((d) => (
                          <tr key={d.id}>
                            <td className="px-4 py-3 font-medium text-slate-100">
                              {d.label}
                            </td>
                            <td className="px-4 py-3 capitalize text-slate-300">
                              {d.platform.replace('_', ' ')}
                            </td>
                            <td className="px-4 py-3 font-mono text-xs text-slate-400">
                              {d.hardwareIdentifier}
                            </td>
                            <td className="px-4 py-3">
                              <span
                                className={`text-xs font-semibold capitalize ${
                                  d.status === 'active'
                                    ? 'text-emerald-400'
                                    : 'text-red-400'
                                }`}
                              >
                                {d.status}
                              </span>
                            </td>
                            {isAdmin && (
                              <td className="px-4 py-3 text-right">
                                {d.status === 'active' && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setConfirmState({
                                        open: true,
                                        title: 'Revoke Device',
                                        description: `Revoke hardware credentials for ${d.label} (${d.hardwareIdentifier})?`,
                                        confirmLabel: 'Revoke Device',
                                        destructive: true,
                                        onConfirm: async () => {
                                          await api.revokeDevice(d.id);
                                          setConfirmState(null);
                                          await loadAll();
                                        },
                                      })
                                    }
                                    className="text-xs font-medium text-red-400 hover:underline"
                                  >
                                    Revoke
                                  </button>
                                )}
                              </td>
                            )}
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* ---------------- EMERGENCIES ---------------- */}
          {!loading && section === 'emergencies' && (
            <div className="space-y-4">
              {emergencies.length === 0 ? (
                <div className="rounded-xl border border-slate-800/90 bg-[#0b1628] p-10 text-center text-sm text-slate-400">
                  No emergency alerts have been triggered across your assigned sites.
                </div>
              ) : (
                emergencies.map((alert) => (
                  <div
                    key={alert.id}
                    className={`rounded-xl border p-5 ${
                      alert.status === 'active'
                        ? 'border-red-500/50 bg-red-950/25'
                        : 'border-slate-800 bg-[#0b1628]'
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-4">
                      <div>
                        <p className="text-xs text-slate-400">
                          {alert.siteName}
                          {alert.channelName ? ` · ${alert.channelName}` : ''} ·{' '}
                          <span
                            className={`font-semibold capitalize ${
                              alert.status === 'active'
                                ? 'text-red-400'
                                : alert.status === 'acknowledged'
                                  ? 'text-amber-400'
                                  : 'text-emerald-400'
                            }`}
                          >
                            {alert.status}
                          </span>
                        </p>
                        <h3 className="mt-1 text-base font-semibold text-white">
                          {alert.message}
                        </h3>
                        <p className="mt-1 text-xs text-slate-400">
                          Reported by {alert.senderName} ({alert.senderEmployeeId})
                          {alert.locationNote ? ` · Zone: ${alert.locationNote}` : ''} ·{' '}
                          {new Date(alert.createdAt).toLocaleString()}
                        </p>
                      </div>
                      {alert.status !== 'resolved' && (
                        <div className="flex gap-2">
                          {alert.status === 'active' && (
                            <button
                              type="button"
                              onClick={() => handleEmergencyAction(alert, 'acknowledged')}
                              className="min-h-[36px] rounded-lg border border-amber-500/40 px-3 text-xs font-medium text-amber-200 hover:bg-amber-600/20"
                            >
                              Acknowledge
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => handleEmergencyAction(alert, 'resolved')}
                            className="min-h-[36px] rounded-lg bg-emerald-600 px-3 text-xs font-semibold text-white hover:bg-emerald-500"
                          >
                            Mark Resolved
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          )}

          {/* ---------------- AUDIT LOGS ---------------- */}
          {!loading && section === 'audit' && isAdmin && (
            <div className="space-y-4">
              <div className="relative max-w-md">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
                <input
                  type="text"
                  value={auditSearch}
                  onChange={(e) => setAuditSearch(e.target.value)}
                  placeholder="Filter by action, actor, or target..."
                  className="min-h-[42px] w-full rounded-lg border border-slate-700/80 bg-[#0b1628] pl-9 pr-3 text-sm text-slate-100 placeholder-slate-500 focus:border-blue-500 focus:outline-none"
                />
              </div>

              <div className="overflow-x-auto rounded-xl border border-slate-800/90 bg-[#0b1628]">
                <table className="w-full min-w-[720px] text-left text-xs">
                  <thead className="border-b border-slate-800 text-slate-400">
                    <tr>
                      <th className="px-4 py-3 font-medium">Timestamp</th>
                      <th className="px-4 py-3 font-medium">Action</th>
                      <th className="px-4 py-3 font-medium">Actor</th>
                      <th className="px-4 py-3 font-medium">Target</th>
                      <th className="px-4 py-3 font-medium">Details</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {filteredAudit.length === 0 ? (
                      <tr>
                        <td
                          colSpan={5}
                          className="px-4 py-8 text-center text-sm text-slate-400"
                        >
                          No audit entries match your filter.
                        </td>
                      </tr>
                    ) : (
                      filteredAudit.map((log) => (
                        <tr key={log.id}>
                          <td className="px-4 py-3 font-mono text-slate-400 tabular-nums">
                            {new Date(log.createdAt).toLocaleString()}
                          </td>
                          <td className="px-4 py-3 font-mono text-sky-300">
                            {log.action}
                          </td>
                          <td className="px-4 py-3 text-slate-200">
                            {log.actorName || log.actorEmail || 'System'}
                          </td>
                          <td className="px-4 py-3 font-mono text-slate-400">
                            {log.targetType}
                          </td>
                          <td className="max-w-xs truncate px-4 py-3 font-mono text-slate-400">
                            {JSON.stringify(log.details)}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* ---------------- INTEGRATIONS & SETUP ---------------- */}
          {!loading && section === 'setup' && isAdmin && (
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
              <div className="rounded-xl border border-slate-800/90 bg-[#0b1628] p-6">
                <h2 className="font-display text-lg font-semibold text-white">
                  Supabase PostgreSQL &amp; RLS Migrations
                </h2>
                <p className="mt-2 text-sm text-slate-400">
                  Active database mode:{' '}
                  <span
                    className={
                      systemStatus.activeStoreMode === 'supabase_external'
                        ? 'font-semibold text-emerald-400'
                        : 'font-semibold text-amber-400'
                    }
                  >
                    {systemStatus.activeStoreMode === 'supabase_external'
                      ? 'Live Supabase Connected (PostgreSQL + Auth)'
                      : 'Local Persistent Store (awaiting Supabase env keys)'}
                  </span>
                </p>
                <p className="mt-1.5 text-xs text-slate-400">
                  Client public config:{' '}
                  {supabaseEnv.configured ? 'Configured' : 'Not set'} · Server
                  service key:{' '}
                  {systemStatus.supabaseConfigured ? 'Configured' : 'Not set'}
                </p>
                <ul className="mt-4 space-y-2 font-mono text-xs text-slate-300">
                  <li>/supabase/all_in_one_setup.sql (all-in-one idempotent script)</li>
                  <li>/supabase/migrations/001_initial_schema.sql (13 tables)</li>
                  <li>/supabase/migrations/002_rls_policies.sql (RLS &amp; guards)</li>
                  <li>/supabase/migrations/003_seed_reference_roles.sql</li>
                </ul>
              </div>

              <div className="rounded-xl border border-slate-800/90 bg-[#0b1628] p-6">
                <h2 className="font-display text-lg font-semibold text-white">
                  LiveKit WebRTC SFU (Online Voice)
                </h2>
                <p className="mt-2 text-sm text-slate-400">
                  Server credential status:{' '}
                  <span
                    className={
                      systemStatus.livekitConfigured
                        ? 'font-semibold text-emerald-400'
                        : 'font-semibold text-amber-400'
                    }
                  >
                    {systemStatus.livekitConfigured
                      ? 'Ready (server mints HS256 audio room tokens)'
                      : 'Setup Required'}
                  </span>
                </p>
                <p className="mt-3 text-xs leading-relaxed text-slate-400">
                  Set <code className="font-mono text-slate-200">LIVEKIT_URL</code>,{' '}
                  <code className="font-mono text-slate-200">LIVEKIT_API_KEY</code>, and{' '}
                  <code className="font-mono text-slate-200">LIVEKIT_API_SECRET</code>{' '}
                  strictly on the server. Secrets are never shipped to browser or mobile clients.
                </p>
              </div>
            </div>
          )}
        </main>
      </div>

      {/* Role & Site Editor Modal */}
      {selectedPerson && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#030912]/80 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
        >
          <form
            onSubmit={handleSaveRole}
            className="w-full max-w-md rounded-xl border border-slate-700 bg-[#0d1a2d] p-6"
          >
            <h3 className="font-display text-lg font-bold text-white">
              Assign Role &amp; Sites
            </h3>
            <p className="mt-1 text-xs text-slate-400">
              {selectedPerson.fullName} · {selectedPerson.employeeId}
            </p>
            <div className="mt-4 space-y-4">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  Role
                </label>
                <select
                  value={editRole}
                  onChange={(e) => setEditRole(e.target.value as AppRole)}
                  className="min-h-[42px] w-full rounded-lg border border-slate-700 bg-[#07101d] px-3 text-sm text-slate-100"
                >
                  <option value="worker">Worker</option>
                  <option value="supervisor">Supervisor</option>
                  <option value="site_admin">Site Admin</option>
                  {isSuper && <option value="super_admin">Super Admin</option>}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  Primary Site
                </label>
                <select
                  value={editPrimarySite}
                  onChange={(e) => setEditPrimarySite(e.target.value)}
                  className="min-h-[42px] w-full rounded-lg border border-slate-700 bg-[#07101d] px-3 text-sm text-slate-100"
                >
                  {sites.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1.5 block text-xs font-medium text-slate-300">
                  Assigned Sites
                </label>
                <div className="space-y-1.5">
                  {sites.map((s) => {
                    const checked = editAssignedSites.includes(s.id);
                    return (
                      <label
                        key={s.id}
                        className="flex cursor-pointer items-center gap-2 text-sm text-slate-200"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => {
                            if (e.target.checked) {
                              setEditAssignedSites((prev) => Array.from(new Set([...prev, s.id])));
                            } else {
                              setEditAssignedSites((prev) => prev.filter((id) => id !== s.id));
                            }
                          }}
                        />
                        {s.name}
                      </label>
                    );
                  })}
                </div>
              </div>
            </div>
            <div className="mt-6 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setSelectedPerson(null)}
                className="min-h-[40px] rounded-lg border border-slate-700 px-4 text-sm text-slate-200"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="min-h-[40px] rounded-lg bg-blue-600 px-4 text-sm font-semibold text-white hover:bg-blue-500"
              >
                Save Changes
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Channel Membership Drawer Modal */}
      {manageMembersChannel && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#030912]/80 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-lg rounded-xl border border-slate-700 bg-[#0d1a2d] p-6">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h3 className="font-display text-lg font-bold text-white">
                  Channel Members — {manageMembersChannel.name}
                </h3>
                <p className="mt-0.5 text-xs text-slate-400">
                  Only assigned approved members can listen or transmit.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setManageMembersChannel(null)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 flex flex-wrap gap-2">
              <select
                value={memberPickId}
                onChange={(e) => setMemberPickId(e.target.value)}
                className="min-h-[40px] flex-1 rounded-lg border border-slate-700 bg-[#07101d] px-3 text-sm text-slate-100"
              >
                <option value="">Select approved employee...</option>
                {personnel
                  .filter(
                    (p) =>
                      p.status === 'approved' &&
                      !manageMembersChannel.members.some((m) => m.profileId === p.id)
                  )
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.fullName} ({p.employeeId})
                    </option>
                  ))}
              </select>
              <label className="flex items-center gap-1.5 px-2 text-xs text-slate-300">
                <input
                  type="checkbox"
                  checked={memberCanPublish}
                  onChange={(e) => setMemberCanPublish(e.target.checked)}
                />
                Can Talk
              </label>
              <button
                type="button"
                disabled={!memberPickId}
                onClick={handleAssignMember}
                className="min-h-[40px] rounded-lg bg-blue-600 px-4 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
              >
                Add
              </button>
            </div>

            <ul className="mt-4 max-h-64 divide-y divide-slate-800 overflow-y-auto rounded-lg border border-slate-800">
              {manageMembersChannel.members.length === 0 ? (
                <li className="p-4 text-center text-xs text-slate-400">
                  No members assigned yet.
                </li>
              ) : (
                manageMembersChannel.members.map((m) => (
                  <li
                    key={m.profileId}
                    className="flex items-center justify-between px-3.5 py-2.5 text-sm"
                  >
                    <div>
                      <p className="font-medium text-slate-100">{m.fullName}</p>
                      <p className="text-xs text-slate-400">
                        {m.employeeId} · {m.canPublish ? 'Talk & Listen' : 'Listen only'}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        handleRemoveMember(manageMembersChannel.id, m.profileId)
                      }
                      className="rounded p-1.5 text-slate-400 hover:bg-slate-800 hover:text-red-400"
                      aria-label={`Remove ${m.fullName}`}
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </li>
                ))
              )}
            </ul>
          </div>
        </div>
      )}

      {/* Confirmation Dialog */}
      {confirmState && (
        <ConfirmDialog
          open={confirmState.open}
          title={confirmState.title}
          description={confirmState.description}
          confirmLabel={confirmState.confirmLabel}
          destructive={confirmState.destructive}
          onConfirm={confirmState.onConfirm}
          onCancel={() => setConfirmState(null)}
        />
      )}
    </div>
  );
}

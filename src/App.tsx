import React, { useCallback, useEffect, useState } from 'react';
import { api, setAuthToken } from './lib/api';
import { useRealtime } from './lib/useRealtime';
import { AuthScreen } from './components/AuthScreen';
import { WorkerRadioView } from './components/WorkerRadioView';
import { AdminPortal } from './components/AdminPortal';
import type {
  ActiveFloorLock,
  ChannelWithMeta,
  EmergencyAlert,
  Profile,
  Site,
  SystemStatus,
} from './shared/types';

type ActiveView = 'admin' | 'radio';

export default function App() {
  const [systemStatus, setSystemStatus] = useState<SystemStatus | null>(null);
  const [bootError, setBootError] = useState<string | null>(null);

  const [profile, setProfile] = useState<Profile | null>(null);
  const [sites, setSites] = useState<Site[]>([]);
  const [channels, setChannels] = useState<ChannelWithMeta[]>([]);
  const [onlineUserIds, setOnlineUserIds] = useState<Set<string>>(new Set());
  const [activeFloors, setActiveFloors] = useState<
    Record<string, ActiveFloorLock | null>
  >({});
  const [openEmergencies, setOpenEmergencies] = useState<EmergencyAlert[]>([]);
  const [activeView, setActiveView] = useState<ActiveView>('radio');
  const [refreshTick, setRefreshTick] = useState(0);
  const [lastDeniedMessage, setLastDeniedMessage] = useState<string | null>(null);

  const loadSystemStatus = useCallback(async () => {
    try {
      const status = await api.getSystemStatus();
      setSystemStatus(status);
      setBootError(null);
    } catch (err) {
      setBootError(
        err instanceof Error && err.message
          ? err.message
          : 'Unable to reach the SIMONE 2WAY RADIO server.'
      );
    }
  }, []);

  const loadSessionContext = useCallback(async () => {
    try {
      const me = await api.me();
      setProfile(me.profile);
      setSites(me.sites);
      setChannels(me.channels);
      setOnlineUserIds(new Set(me.onlineUserIds));
      setOpenEmergencies(me.openEmergencies);
      const nextFloors: Record<string, ActiveFloorLock | null> = {};
      for (const ch of me.channels) {
        if (ch.activeFloor) nextFloors[ch.id] = ch.activeFloor;
      }
      setActiveFloors(nextFloors);
      setSystemStatus((prev) =>
        prev ? { ...prev, livekitConfigured: me.livekitConfigured } : prev
      );
    } catch {
      // ignore if signed out
    }
  }, []);

  useEffect(() => {
    loadSystemStatus();
  }, [loadSystemStatus]);

  const isApproved = profile?.status === 'approved';
  const canOpenAdmin = Boolean(
    isApproved &&
      profile &&
      (profile.roleKey === 'super_admin' ||
        profile.roleKey === 'site_admin' ||
        profile.roleKey === 'supervisor')
  );

  const handleLogout = useCallback(async () => {
    try {
      await api.logout();
    } catch {
      // ignore
    }
    setAuthToken(null);
    setProfile(null);
    setChannels([]);
    setActiveFloors({});
    setOpenEmergencies([]);
    setOnlineUserIds(new Set());
    loadSystemStatus();
  }, [loadSystemStatus]);

  const { connectionState, send: sendWs } = useRealtime(Boolean(isApproved), {
    onFloorUpdate: (channelId, floor) => {
      setActiveFloors((prev) => ({ ...prev, [channelId]: floor }));
      if (!floor) setLastDeniedMessage(null);
    },
    onPttDenied: (_channelId, error) => {
      setLastDeniedMessage(error);
    },
    onPresenceUpdate: (ids) => {
      setOnlineUserIds(new Set(ids));
    },
    onEmergencyCreated: (alert) => {
      setOpenEmergencies((prev) =>
        prev.some((a) => a.id === alert.id) ? prev : [alert, ...prev]
      );
      setRefreshTick((t) => t + 1);
    },
    onEmergencyUpdated: (alert) => {
      setOpenEmergencies((prev) =>
        alert.status === 'resolved'
          ? prev.filter((a) => a.id !== alert.id)
          : prev.map((a) => (a.id === alert.id ? alert : a))
      );
      setRefreshTick((t) => t + 1);
    },
    onChannelOrActivityChange: () => {
      loadSessionContext();
      setRefreshTick((t) => t + 1);
    },
    onSessionRevoked: () => {
      handleLogout();
    },
  });

  const handleAuthenticated = useCallback(
    async (token: string, nextProfile: Profile) => {
      setAuthToken(token);
      setProfile(nextProfile);
      await loadSystemStatus();
      if (nextProfile.status === 'approved') {
        await loadSessionContext();
        setActiveView(
          nextProfile.roleKey === 'super_admin' ||
            nextProfile.roleKey === 'site_admin' ||
            nextProfile.roleKey === 'supervisor'
            ? 'admin'
            : 'radio'
        );
      }
    },
    [loadSystemStatus, loadSessionContext]
  );

  if (bootError) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#07101d] px-4 text-center">
        <div className="max-w-md rounded-xl border border-red-500/40 bg-[#0d1a2d] p-8">
          <h1 className="font-display text-xl font-bold text-white">
            Connection Error
          </h1>
          <p className="mt-2 text-sm text-slate-300">{bootError}</p>
          <button
            type="button"
            onClick={loadSystemStatus}
            className="mt-5 min-h-[42px] rounded-lg bg-blue-600 px-5 text-sm font-semibold text-white hover:bg-blue-500"
          >
            Retry Connection
          </button>
        </div>
      </div>
    );
  }

  if (!systemStatus) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#07101d] text-sm text-slate-400">
        Loading SIMONE 2WAY RADIO...
      </div>
    );
  }

  if (!profile || profile.status !== 'approved') {
    return (
      <AuthScreen
        systemStatus={systemStatus}
        existingProfile={profile}
        onAuthenticated={handleAuthenticated}
        onLogout={handleLogout}
      />
    );
  }

  if (activeView === 'admin' && canOpenAdmin) {
    return (
      <AdminPortal
        profile={profile}
        sites={sites}
        systemStatus={systemStatus}
        connectionState={connectionState}
        activeFloors={activeFloors}
        refreshTick={refreshTick}
        onOpenRadio={() => setActiveView('radio')}
        onLogout={handleLogout}
        onDataMutated={() => {
          loadSessionContext();
          setRefreshTick((t) => t + 1);
        }}
      />
    );
  }

  return (
    <WorkerRadioView
      profile={profile}
      sites={sites}
      channels={channels}
      activeFloors={activeFloors}
      onlineUserIds={onlineUserIds}
      openEmergencies={openEmergencies}
      connectionState={connectionState}
      livekitConfigured={systemStatus.livekitConfigured}
      canOpenAdmin={canOpenAdmin}
      onSwitchToAdmin={() => setActiveView('admin')}
      onLogout={handleLogout}
      onSendWs={sendWs}
      onEmergencyCreated={(alert) => {
        setOpenEmergencies((prev) =>
          prev.some((a) => a.id === alert.id) ? prev : [alert, ...prev]
        );
      }}
      lastDeniedMessage={lastDeniedMessage}
      onClearDeniedMessage={() => setLastDeniedMessage(null)}
    />
  );
}

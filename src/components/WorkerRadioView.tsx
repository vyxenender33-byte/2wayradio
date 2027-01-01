import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Mic,
  MicOff,
  Radio,
  Users,
  AlertTriangle,
  Wifi,
  WifiOff,
  Volume2,
  ShieldAlert,
  User,
  LogOut,
  Lock,
  Signal,
  LayoutDashboard,
} from 'lucide-react';
import { api, ApiError, type LiveKitTokenResponse } from '../lib/api';
import type { ConnectionState } from '../lib/useRealtime';
import { RADIO_MODES } from '../lib/rfAdapter';
import type {
  ActiveFloorLock,
  ChannelWithMeta,
  EmergencyAlert,
  Profile,
  RadioMode,
  Site,
} from '../shared/types';
import { ConfirmDialog } from './ConfirmDialog';

interface WorkerRadioViewProps {
  profile: Profile;
  sites: Site[];
  channels: ChannelWithMeta[];
  activeFloors: Record<string, ActiveFloorLock | null>;
  onlineUserIds: Set<string>;
  openEmergencies: EmergencyAlert[];
  connectionState: ConnectionState;
  livekitConfigured: boolean;
  canOpenAdmin: boolean;
  onSwitchToAdmin?: () => void;
  onLogout: () => void;
  onSendWs: (type: string, payload?: Record<string, unknown>) => boolean;
  onEmergencyCreated: (alert: EmergencyAlert) => void;
  lastDeniedMessage: string | null;
  onClearDeniedMessage: () => void;
}

type MobileTab = 'radio' | 'channels' | 'alerts' | 'profile';

export function WorkerRadioView({
  profile,
  sites,
  channels,
  activeFloors,
  onlineUserIds,
  openEmergencies,
  connectionState,
  livekitConfigured,
  canOpenAdmin,
  onSwitchToAdmin,
  onLogout,
  onSendWs,
  onEmergencyCreated,
  lastDeniedMessage,
  onClearDeniedMessage,
}: WorkerRadioViewProps) {
  const [selectedChannelId, setSelectedChannelId] = useState<string | null>(
    channels[0]?.id ?? null
  );
  const [mobileTab, setMobileTab] = useState<MobileTab>('radio');
  const [radioMode, setRadioMode] = useState<RadioMode>('online');

  // Microphone & Web Audio real input meter (zero fake audio)
  const [micPermission, setMicPermission] = useState<
    'unknown' | 'granted' | 'denied' | 'unsupported'
  >('unknown');
  const [micLevel, setMicLevel] = useState(0);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const meterFrameRef = useRef<number | null>(null);

  // PTT state
  const [isHoldingPtt, setIsHoldingPtt] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [tokenInfo, setTokenInfo] = useState<LiveKitTokenResponse | null>(null);

  // Emergency dialog state
  const [emergencyOpen, setEmergencyOpen] = useState(false);
  const [emergencyMsg, setEmergencyMsg] = useState('');
  const [emergencyLocation, setEmergencyLocation] = useState('');
  const [emergencySending, setEmergencySending] = useState(false);

  const activeChannels = channels.filter((c) => c.status !== 'archived');
  const selectedChannel =
    activeChannels.find((c) => c.id === selectedChannelId) ?? activeChannels[0] ?? null;

  useEffect(() => {
    if (!selectedChannelId && activeChannels[0]) {
      setSelectedChannelId(activeChannels[0].id);
    }
  }, [activeChannels, selectedChannelId]);

  useEffect(() => {
    if (!selectedChannel) {
      setTokenInfo(null);
      return;
    }
    onSendWs('channel:select', { channelId: selectedChannel.id });
    api
      .requestLiveKitToken(selectedChannel.id)
      .then((res) => setTokenInfo(res))
      .catch(() => setTokenInfo(null));
  }, [selectedChannel?.id, onSendWs]);

  // Clean up audio stream on unmount
  useEffect(() => {
    return () => {
      if (meterFrameRef.current) cancelAnimationFrame(meterFrameRef.current);
      if (audioCtxRef.current) audioCtxRef.current.close().catch(() => {});
      if (mediaStreamRef.current) {
        mediaStreamRef.current.getTracks().forEach((t) => t.stop());
      }
    };
  }, []);

  const ensureMicrophone = useCallback(async (): Promise<boolean> => {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setMicPermission('unsupported');
      return false;
    }
    if (mediaStreamRef.current && mediaStreamRef.current.active) {
      setMicPermission('granted');
      return true;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      mediaStreamRef.current = stream;
      setMicPermission('granted');

      const AudioContextCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;
      if (AudioContextCtor) {
        const ctx = new AudioContextCtor();
        audioCtxRef.current = ctx;
        const src = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        src.connect(analyser);
        const data = new Uint8Array(analyser.frequencyBinCount);
        const tick = () => {
          analyser.getByteFrequencyData(data);
          let sum = 0;
          for (let i = 0; i < data.length; i += 1) sum += data[i];
          const avg = sum / data.length / 255;
          setMicLevel(Math.min(100, Math.round(avg * 180)));
          meterFrameRef.current = requestAnimationFrame(tick);
        };
        meterFrameRef.current = requestAnimationFrame(tick);
      }
      return true;
    } catch {
      setMicPermission('denied');
      setLocalError(
        'Microphone access was denied. Enable microphone permission in your browser settings to transmit voice.'
      );
      return false;
    }
  }, []);

  const floor = selectedChannel ? activeFloors[selectedChannel.id] ?? null : null;
  const isSelfTransmitting = floor?.speakerProfileId === profile.id;
  const isChannelBusy = Boolean(floor && floor.speakerProfileId !== profile.id);
  const canTransmitOnSelected = Boolean(
    selectedChannel &&
      selectedChannel.status === 'active' &&
      (profile.roleKey === 'super_admin' ||
        (profile.roleKey === 'site_admin' &&
          profile.assignedSiteIds.includes(selectedChannel.siteId)) ||
        selectedChannel.members.some(
          (m) => m.profileId === profile.id && m.canPublish
        ))
  );

  const startTransmit = useCallback(async () => {
    setLocalError(null);
    onClearDeniedMessage();
    if (!selectedChannel) return;
    if (radioMode === 'offline_rf_gateway') {
      setLocalError(
        'Offline RF radio hardware gateway is not integrated. Switch to Online IP mode to use floor control signaling.'
      );
      return;
    }
    if (!canTransmitOnSelected) {
      setLocalError('You have listen-only access on this channel.');
      return;
    }
    if (connectionState !== 'connected') {
      setLocalError('Connection offline. Reconnecting to dispatch server...');
      return;
    }
    if (isChannelBusy && profile.roleKey !== 'super_admin') {
      setLocalError(
        `Channel busy — ${floor?.speakerName ?? 'another operator'} is transmitting.`
      );
      return;
    }

    // Request genuine microphone permission when user presses PTT (non-blocking for signaling if unavailable)
    if (micPermission === 'unknown') {
      await ensureMicrophone();
    }

    setIsHoldingPtt(true);
    const sent = onSendWs('ptt:acquire', {
      channelId: selectedChannel.id,
      preempt: profile.roleKey === 'super_admin' && isChannelBusy,
    });
    if (!sent) {
      try {
        await api.acquirePtt(selectedChannel.id);
      } catch (err) {
        setIsHoldingPtt(false);
        setLocalError(err instanceof ApiError ? err.message : 'Could not acquire channel.');
      }
    }
  }, [
    selectedChannel,
    radioMode,
    canTransmitOnSelected,
    connectionState,
    isChannelBusy,
    floor?.speakerName,
    profile.roleKey,
    micPermission,
    ensureMicrophone,
    onSendWs,
    onClearDeniedMessage,
  ]);

  const stopTransmit = useCallback(async () => {
    if (!isHoldingPtt && !isSelfTransmitting) return;
    setIsHoldingPtt(false);
    if (!selectedChannel) return;
    const sent = onSendWs('ptt:release', { channelId: selectedChannel.id });
    if (!sent) {
      api.releasePtt(selectedChannel.id).catch(() => {});
    }
  }, [isHoldingPtt, isSelfTransmitting, selectedChannel, onSendWs]);

  // Spacebar hold-to-talk (when not typing in inputs)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || e.repeat) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT')
      ) {
        return;
      }
      if (emergencyOpen || mobileTab !== 'radio') return;
      e.preventDefault();
      startTransmit();
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code !== 'Space') return;
      stopTransmit();
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [startTransmit, stopTransmit, emergencyOpen, mobileTab]);

  const handleEmergencySubmit = async () => {
    if (emergencyMsg.trim().length < 3) return;
    setEmergencySending(true);
    try {
      const res = await api.createEmergency({
        channelId: selectedChannel?.id ?? null,
        message: emergencyMsg.trim(),
        locationNote: emergencyLocation.trim() || null,
      });
      onEmergencyCreated(res.alert);
      setEmergencyOpen(false);
      setEmergencyMsg('');
      setEmergencyLocation('');
    } catch (err) {
      setLocalError(
        err instanceof ApiError ? err.message : 'Unable to send emergency alert.'
      );
    } finally {
      setEmergencySending(false);
    }
  };

  const primarySite = sites.find((s) => s.id === profile.primarySiteId);
  const displayError = localError || lastDeniedMessage;

  return (
    <div className="flex min-h-screen flex-col bg-[#07101d] text-slate-100">
      {/* Compact Sticky Header (<= 56px for 15% mobile sticky cap) */}
      <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-4 border-b border-slate-800/80 bg-[#091323]/95 px-4 backdrop-blur-md lg:px-6">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-blue-600 text-white">
            <Radio className="h-4 w-4" />
          </div>
          <span className="truncate font-display text-sm font-bold tracking-wide text-white sm:text-base">
            SIMONE 2WAY RADIO
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-3">
          <div className="flex items-center gap-1.5 text-xs font-medium">
            {connectionState === 'connected' ? (
              <>
                <Wifi className="h-3.5 w-3.5 text-emerald-400" />
                <span className="hidden text-emerald-300 sm:inline">Connected</span>
              </>
            ) : (
              <>
                <WifiOff className="h-3.5 w-3.5 text-amber-400" />
                <span className="hidden text-amber-300 sm:inline capitalize">
                  {connectionState}
                </span>
              </>
            )}
          </div>

          {canOpenAdmin && onSwitchToAdmin && (
            <button
              type="button"
              onClick={onSwitchToAdmin}
              className="inline-flex min-h-[36px] items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-700 bg-[#0f1f36] px-3 text-xs font-medium text-slate-100 transition-colors hover:border-blue-500/60 hover:bg-[#142947]"
            >
              <LayoutDashboard className="h-3.5 w-3.5" />
              Admin
            </button>
          )}
        </div>
      </header>

      {/* Active Emergency Banner */}
      {openEmergencies.length > 0 && (
        <div className="flex items-center justify-between gap-4 border-b border-red-500/40 bg-red-950/70 px-4 py-2.5 text-xs sm:text-sm lg:px-6">
          <div className="flex min-w-0 items-center gap-2.5">
            <ShieldAlert className="h-4 w-4 shrink-0 text-red-300" />
            <p className="truncate font-medium text-red-100">
              Active Emergency ({openEmergencies[0].siteName}): {openEmergencies[0].message}
            </p>
          </div>
          <span className="shrink-0 font-mono text-xs text-red-200 tabular-nums">
            {openEmergencies.length} open
          </span>
        </div>
      )}

      {/* Main Responsive Workspace (full desktop 3-column grid; tabbed on mobile) */}
      <main className="mx-auto grid w-full max-w-[1440px] flex-1 grid-cols-1 gap-0 pb-20 lg:grid-cols-12 lg:pb-0">
        {/* Left Rail: Channels List */}
        <aside
          className={`border-slate-800/80 bg-[#091424] lg:col-span-3 lg:block lg:border-r ${
            mobileTab === 'channels' ? 'block' : 'hidden'
          }`}
        >
          <div className="flex items-center justify-between border-b border-slate-800/70 px-4 py-4">
            <h2 className="font-display text-sm font-semibold text-slate-200">
              Authorized Channels
            </h2>
            <span className="font-mono text-xs text-slate-400 tabular-nums">
              {activeChannels.length}
            </span>
          </div>

          {activeChannels.length === 0 ? (
            <div className="p-6 text-center text-sm text-slate-400">
              No channels have been assigned to your profile yet. Contact your Site Admin.
            </div>
          ) : (
            <ul className="divide-y divide-slate-800/60">
              {activeChannels.map((ch) => {
                const chFloor = activeFloors[ch.id];
                const isSelected = selectedChannel?.id === ch.id;
                const siteName = sites.find((s) => s.id === ch.siteId)?.code ?? '';
                return (
                  <li key={ch.id}>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedChannelId(ch.id);
                        setLocalError(null);
                        onClearDeniedMessage();
                        setMobileTab('radio');
                      }}
                      className={`flex min-h-[64px] w-full flex-col justify-center px-4 py-3 text-left transition-colors ${
                        isSelected
                          ? 'bg-blue-600/15 text-white'
                          : 'text-slate-300 hover:bg-slate-800/40'
                      }`}
                    >
                      <div className="flex w-full items-center justify-between gap-2">
                        <span className="truncate text-sm font-semibold">
                          {ch.name}
                        </span>
                        <span className="shrink-0 font-mono text-[11px] text-slate-400">
                          {siteName}
                        </span>
                      </div>
                      <div className="mt-1 flex items-center gap-2 text-xs text-slate-400">
                        <span className="capitalize">{ch.channelType}</span>
                        <span aria-hidden="true">·</span>
                        <span className="tabular-nums">{ch.memberCount} members</span>
                        {chFloor && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-medium text-sky-400">
                              Live: {chFloor.speakerName.split(' ')[0]}
                            </span>
                          </>
                        )}
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </aside>

        {/* Center Transceiver Console */}
        <section
          className={`bg-industrial-grid flex flex-col justify-between p-5 sm:p-8 lg:col-span-6 lg:flex ${
            mobileTab === 'radio' ? 'flex' : 'hidden'
          }`}
        >
          {/* Top Mode Switch & Selected Channel Header */}
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="inline-flex rounded-lg border border-slate-800 bg-[#0b1628] p-1">
                {RADIO_MODES.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => {
                      setRadioMode(m.id);
                      setLocalError(null);
                    }}
                    className={`min-h-[36px] rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                      radioMode === m.id
                        ? m.id === 'online'
                          ? 'bg-blue-600 text-white'
                          : 'bg-amber-600/80 text-white'
                        : 'text-slate-400 hover:text-slate-100'
                    }`}
                  >
                    {m.shortLabel}
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={ensureMicrophone}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-slate-700/80 bg-[#0d1a2d] px-3 text-xs font-medium text-slate-200 transition-colors hover:bg-slate-800"
              >
                {micPermission === 'granted' ? (
                  <>
                    <Mic className="h-3.5 w-3.5 text-emerald-400" />
                    Mic Ready
                  </>
                ) : micPermission === 'denied' ? (
                  <>
                    <MicOff className="h-3.5 w-3.5 text-red-400" />
                    Mic Blocked
                  </>
                ) : (
                  <>
                    <Mic className="h-3.5 w-3.5 text-slate-400" />
                    Enable Mic
                  </>
                )}
              </button>
            </div>

            {selectedChannel ? (
              <div className="rounded-xl border border-slate-800 bg-[#0b1628]/90 p-5">
                <div className="flex items-start justify-between gap-4">
                  <div className="min-w-0">
                    <p className="font-mono text-xs text-sky-400">
                      {selectedChannel.code} · {selectedChannel.channelType}
                    </p>
                    <h1 className="mt-1 truncate font-display text-2xl font-bold text-white">
                      {selectedChannel.name}
                    </h1>
                    <p className="mt-1 text-sm text-slate-400">
                      {selectedChannel.description}
                    </p>
                  </div>
                  <div className="shrink-0 text-right">
                    <p className="text-xs text-slate-400">Voice Bridge</p>
                    <p
                      className={`mt-0.5 text-xs font-semibold ${
                        livekitConfigured ? 'text-emerald-400' : 'text-amber-400'
                      }`}
                    >
                      {livekitConfigured ? 'LiveKit Connected' : 'Setup Required'}
                    </p>
                  </div>
                </div>

                {/* Live Floor Speaker Bar */}
                <div className="mt-4 flex items-center justify-between border-t border-slate-800/80 pt-3.5 text-sm">
                  {isSelfTransmitting ? (
                    <div className="flex items-center gap-2 text-red-300">
                      <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-red-500" />
                      <span className="font-semibold">
                        You are transmitting (holding floor)
                      </span>
                    </div>
                  ) : isChannelBusy && floor ? (
                    <div className="flex items-center gap-2 text-sky-300">
                      <Volume2 className="h-4 w-4 text-sky-400" />
                      <span className="font-semibold">
                        Receiving: {floor.speakerName} ({floor.speakerEmployeeId})
                      </span>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2 text-slate-400">
                      <Signal className="h-4 w-4 text-slate-500" />
                      <span>Channel clear — ready for push-to-talk</span>
                    </div>
                  )}

                  {!canTransmitOnSelected && (
                    <span className="inline-flex items-center gap-1 text-xs text-amber-300">
                      <Lock className="h-3.5 w-3.5" />
                      Listen only
                    </span>
                  )}
                </div>
              </div>
            ) : (
              <div className="rounded-xl border border-slate-800 bg-[#0b1628] p-8 text-center text-sm text-slate-400">
                Select an authorized channel to begin radio coordination.
              </div>
            )}

            {/* Honest Offline RF Disclosure */}
            {radioMode === 'offline_rf_gateway' && (
              <div className="rounded-xl border border-amber-500/40 bg-amber-950/30 p-4 text-sm text-amber-100">
                <p className="font-semibold">
                  Hardware-Dependent Mode (Not Yet Integrated)
                </p>
                <p className="mt-1 text-xs leading-relaxed text-amber-200/90">
                  Ordinary smartphone hardware cannot transmit 2–3 km off-grid RF
                  radio signals. This adapter interface awaits compatible physical
                  DMR, P25, TETRA, or LoRa repeater/gateway hardware configured by
                  your Super Admin.
                </p>
              </div>
            )}

            {/* Honest LiveKit Voice Bridge Notice */}
            {radioMode === 'online' && !livekitConfigured && selectedChannel && (
              <div className="rounded-xl border border-slate-700/80 bg-[#0d1a2d] px-4 py-3 text-xs leading-relaxed text-slate-300">
                <span className="font-semibold text-sky-400">
                  Audio Media Setup Required:
                </span>{' '}
                {tokenInfo?.setupMessage ??
                  'LiveKit SFU environment credentials are not configured yet. Real server-authoritative PTT floor locking and presence are active; live WebRTC voice audio activates once LIVEKIT_URL, LIVEKIT_API_KEY, and LIVEKIT_API_SECRET are set.'}
              </div>
            )}

            {displayError && (
              <div
                role="alert"
                className="rounded-lg border border-red-500/40 bg-red-950/40 px-4 py-2.5 text-sm text-red-200"
              >
                {displayError}
              </div>
            )}
          </div>

          {/* Center Tactile Circular Push-to-Talk Button */}
          <div className="my-8 flex flex-col items-center justify-center">
            <div className="relative flex h-56 w-56 items-center justify-center sm:h-64 sm:w-64">
              {isSelfTransmitting && (
                <div className="animate-ptt-ring pointer-events-none absolute inset-0 rounded-full border-2 border-red-400" />
              )}
              {isChannelBusy && !isSelfTransmitting && (
                <div className="animate-ptt-ring pointer-events-none absolute inset-0 rounded-full border-2 border-sky-400" />
              )}

              <button
                type="button"
                disabled={!selectedChannel || radioMode === 'offline_rf_gateway'}
                onPointerDown={(e) => {
                  e.preventDefault();
                  e.currentTarget.setPointerCapture?.(e.pointerId);
                  startTransmit();
                }}
                onPointerUp={() => stopTransmit()}
                onPointerCancel={() => stopTransmit()}
                onPointerLeave={() => {
                  if (isHoldingPtt) stopTransmit();
                }}
                aria-label="Hold to talk"
                className={`relative z-10 flex h-48 w-48 select-none touch-none flex-col items-center justify-center rounded-full border-2 transition-transform duration-150 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-blue-400/50 sm:h-56 sm:w-56 ${
                  isSelfTransmitting
                    ? 'scale-95 border-red-300 bg-red-600 text-white shadow-[0_0_50px_rgba(239,68,68,0.45)]'
                    : isChannelBusy
                      ? 'border-sky-500/60 bg-[#0e223d] text-sky-200'
                      : radioMode === 'offline_rf_gateway' || !selectedChannel
                        ? 'cursor-not-allowed border-slate-700 bg-[#0c1829] text-slate-500'
                        : 'border-blue-400/80 bg-gradient-to-b from-blue-600 to-blue-700 text-white shadow-[0_12px_40px_rgba(37,99,235,0.35)] hover:from-blue-500 hover:to-blue-600 active:scale-95'
                }`}
              >
                <Mic className="h-10 w-10 sm:h-12 sm:w-12" />
                <span className="mt-3 font-display text-lg font-bold tracking-wide">
                  {isSelfTransmitting
                    ? 'TRANSMITTING'
                    : isChannelBusy
                      ? 'CHANNEL BUSY'
                      : radioMode === 'offline_rf_gateway'
                        ? 'NO RF LINK'
                        : 'HOLD TO TALK'}
                </span>
                <span className="mt-1 text-xs opacity-80">
                  {isSelfTransmitting
                    ? 'Release to stop'
                    : isChannelBusy
                      ? floor?.speakerName.split(' ')[0]
                      : 'Press & hold or Spacebar'}
                </span>
              </button>
            </div>

            {/* Real Microphone Input Level Meter */}
            <div className="mt-4 w-full max-w-xs">
              <div className="mb-1 flex items-center justify-between text-[11px] text-slate-400">
                <span>Live Microphone Input</span>
                <span className="font-mono tabular-nums">
                  {micPermission === 'granted' ? `${micLevel}%` : micPermission}
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                <div
                  className={`h-full transition-all duration-75 ${
                    isSelfTransmitting ? 'bg-red-400' : 'bg-blue-400'
                  }`}
                  style={{ width: `${micPermission === 'granted' ? micLevel : 0}%` }}
                />
              </div>
            </div>
          </div>

          {/* Emergency Action Bar */}
          <div className="flex items-center justify-between gap-4 border-t border-slate-800/80 pt-5">
            <div className="min-w-0">
              <p className="truncate text-xs text-slate-400">
                {profile.fullName} · {profile.employeeId}
              </p>
              <p className="truncate text-xs text-slate-500">
                {primarySite?.name ?? 'Assigned Site'} · {profile.roleKey.replace('_', ' ')}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setEmergencyOpen(true)}
              className="inline-flex min-h-[44px] shrink-0 items-center gap-2 rounded-lg border border-red-500/50 bg-red-600/20 px-4 py-2 text-sm font-semibold text-red-200 transition-colors hover:bg-red-600 hover:text-white"
            >
              <AlertTriangle className="h-4 w-4" />
              Emergency
            </button>
          </div>
        </section>

        {/* Right Rail: Participants, Alerts & Hardware Card */}
        <aside
          className={`border-slate-800/80 bg-[#091424] lg:col-span-3 lg:block lg:border-l ${
            mobileTab === 'alerts' || mobileTab === 'profile' ? 'block' : 'hidden'
          }`}
        >
          {/* Desktop always shows participants + hardware + alerts summary */}
          <div
            className={`${
              mobileTab === 'profile' ? 'hidden lg:block' : 'block'
            } ${mobileTab === 'alerts' ? 'hidden lg:block' : ''}`}
          >
            <div className="flex items-center justify-between border-b border-slate-800/70 px-4 py-4">
              <div className="flex items-center gap-2">
                <Users className="h-4 w-4 text-slate-400" />
                <h2 className="font-display text-sm font-semibold text-slate-200">
                  Channel Roster
                </h2>
              </div>
              <span className="font-mono text-xs text-slate-400 tabular-nums">
                {selectedChannel?.members.length ?? 0}
              </span>
            </div>

            {selectedChannel && selectedChannel.members.length > 0 ? (
              <ul className="max-h-72 divide-y divide-slate-800/60 overflow-y-auto">
                {selectedChannel.members.map((m) => {
                  const isOnline = onlineUserIds.has(m.profileId);
                  const isSpeaking = floor?.speakerProfileId === m.profileId;
                  return (
                    <li
                      key={m.profileId}
                      className="flex items-center justify-between gap-3 px-4 py-3"
                    >
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-slate-100">
                          {m.fullName}
                        </p>
                        <p className="text-xs text-slate-400">
                          {m.employeeId} · {m.roleKey.replace('_', ' ')}
                        </p>
                      </div>
                      <span
                        className={`shrink-0 text-xs font-medium ${
                          isSpeaking
                            ? 'text-red-400'
                            : isOnline
                              ? 'text-emerald-400'
                              : 'text-slate-500'
                        }`}
                      >
                        {isSpeaking ? 'Speaking' : isOnline ? 'Online' : 'Offline'}
                      </span>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="px-4 py-6 text-xs text-slate-400">
                No members listed for this channel yet.
              </p>
            )}
          </div>

          {/* Alerts Section */}
          <div
            className={`border-t border-slate-800/80 ${
              mobileTab === 'alerts' ? 'block border-t-0' : 'hidden lg:block'
            }`}
          >
            <div className="flex items-center justify-between border-b border-slate-800/70 px-4 py-3.5">
              <h2 className="font-display text-sm font-semibold text-slate-200">
                Open Emergencies
              </h2>
              <span className="font-mono text-xs text-slate-400 tabular-nums">
                {openEmergencies.length}
              </span>
            </div>
            {openEmergencies.length === 0 ? (
              <p className="px-4 py-6 text-xs text-slate-400">
                No active site emergencies reported.
              </p>
            ) : (
              <ul className="divide-y divide-slate-800/60">
                {openEmergencies.slice(0, 5).map((alert) => (
                  <li key={alert.id} className="p-4">
                    <p className="text-xs font-semibold text-red-300">
                      {alert.siteName} · {alert.status}
                    </p>
                    <p className="mt-1 text-sm text-slate-100">{alert.message}</p>
                    <p className="mt-1 text-xs text-slate-400">
                      {alert.senderName} ({alert.senderEmployeeId})
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Hardware visual card (desktop) */}
          <div className="hidden border-t border-slate-800/80 p-4 lg:block">
            <div className="overflow-hidden rounded-lg border border-slate-800 bg-[#0b1628]">
              <img
                src="/src/assets/images/radio_hardware_bg_1798801174129.jpg"
                alt="Ruggedized industrial two-way radio handset"
                referrerPolicy="no-referrer"
                className="h-28 w-full object-cover"
              />
              <div className="p-3">
                <p className="text-xs font-semibold text-slate-200">
                  Hardware Gateway Ready
                </p>
                <p className="mt-1 text-[11px] leading-relaxed text-slate-400">
                  RF bridging (DMR / P25 / RoIP) connects via external gateway
                  adapters once site hardware is installed.
                </p>
              </div>
            </div>
          </div>

          {/* Profile Tab Content (Mobile) + Sign Out (Desktop) */}
          <div
            className={`border-t border-slate-800/80 p-4 ${
              mobileTab === 'profile' ? 'block border-t-0' : 'hidden lg:block'
            }`}
          >
            <div className="mb-3 space-y-1 text-xs">
              <p className="font-semibold text-slate-100">{profile.fullName}</p>
              <p className="text-slate-400">{profile.email}</p>
              <p className="text-slate-400">
                {profile.companyName} · {profile.employeeId}
              </p>
            </div>
            <button
              type="button"
              onClick={onLogout}
              className="flex min-h-[42px] w-full items-center justify-center gap-2 rounded-lg border border-slate-700 bg-transparent px-4 py-2 text-sm font-medium text-slate-200 transition-colors hover:bg-slate-800"
            >
              <LogOut className="h-4 w-4" />
              Sign Out
            </button>
          </div>
        </aside>
      </main>

      {/* Mobile Bottom Tab Navigation (h-16 = ~64px, crisp thumb zone) */}
      <nav
        aria-label="Radio navigation"
        className="fixed bottom-0 left-0 right-0 z-40 grid h-16 grid-cols-4 border-t border-slate-800 bg-[#091323]/95 backdrop-blur-md lg:hidden"
      >
        {(
          [
            { id: 'radio', label: 'Radio', icon: Radio },
            { id: 'channels', label: 'Channels', icon: Users },
            { id: 'alerts', label: 'Alerts', icon: AlertTriangle },
            { id: 'profile', label: 'Profile', icon: User },
          ] as const
        ).map((item) => {
          const Icon = item.icon;
          const active = mobileTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setMobileTab(item.id)}
              className={`flex flex-col items-center justify-center gap-1 text-[11px] font-medium transition-colors ${
                active ? 'text-blue-400' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Icon className="h-5 w-5" />
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Emergency Confirmation Dialog */}
      <ConfirmDialog
        open={emergencyOpen}
        title="Broadcast Site Emergency Alert"
        description="This immediately alerts site supervisors and administrators across your active construction site and records an immutable audit event."
        confirmLabel="Send Emergency Alert"
        destructive
        loading={emergencySending}
        onConfirm={handleEmergencySubmit}
        onCancel={() => setEmergencyOpen(false)}
      >
        <div className="space-y-3">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-300">
              Emergency Details
            </label>
            <textarea
              rows={3}
              required
              value={emergencyMsg}
              onChange={(e) => setEmergencyMsg(e.target.value)}
              placeholder="Describe the incident (injury, hazard, crane issue, evacuation)..."
              className="w-full rounded-lg border border-slate-700 bg-[#07101d] p-3 text-sm text-slate-100 placeholder-slate-500 focus:border-red-500 focus:outline-none"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-300">
              Location / Zone (optional)
            </label>
            <input
              type="text"
              value={emergencyLocation}
              onChange={(e) => setEmergencyLocation(e.target.value)}
              placeholder="e.g. Level 14 East Core, Crane 2"
              className="min-h-[42px] w-full rounded-lg border border-slate-700 bg-[#07101d] px-3 text-sm text-slate-100 placeholder-slate-500 focus:border-red-500 focus:outline-none"
            />
          </div>
        </div>
      </ConfirmDialog>
    </div>
  );
}

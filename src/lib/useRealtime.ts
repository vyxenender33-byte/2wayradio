import { useEffect, useRef, useState, useCallback } from 'react';
import { getAuthToken } from './api';
import type { ActiveFloorLock, EmergencyAlert, PttEvent } from '../shared/types';

export type ConnectionState = 'connecting' | 'connected' | 'reconnecting' | 'offline';

interface RealtimeCallbacks {
  onFloorUpdate: (channelId: string, floor: ActiveFloorLock | null, event?: PttEvent) => void;
  onPttDenied: (channelId: string, error: string, currentSpeaker: ActiveFloorLock | null) => void;
  onPresenceUpdate: (onlineUserIds: string[]) => void;
  onEmergencyCreated: (alert: EmergencyAlert) => void;
  onEmergencyUpdated: (alert: EmergencyAlert) => void;
  onChannelOrActivityChange: () => void;
  onSessionRevoked: (reason: string) => void;
}

export function useRealtime(enabled: boolean, callbacks: RealtimeCallbacks) {
  const [connectionState, setConnectionState] = useState<ConnectionState>('offline');
  const wsRef = useRef<WebSocket | null>(null);
  const cbRef = useRef(callbacks);
  const reconnectAttemptRef = useRef(0);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const disposedRef = useRef(false);

  cbRef.current = callbacks;

  const send = useCallback((type: string, payload: Record<string, unknown> = {}) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type, payload }));
      return true;
    }
    return false;
  }, []);

  useEffect(() => {
    if (!enabled) {
      setConnectionState('offline');
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
      return;
    }

    disposedRef.current = false;

    const connect = () => {
      if (disposedRef.current) return;
      const token = getAuthToken();
      if (!token) {
        setConnectionState('offline');
        return;
      }

      setConnectionState(reconnectAttemptRef.current > 0 ? 'reconnecting' : 'connecting');
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${protocol}//${window.location.host}/ws`);
      wsRef.current = ws;

      ws.onopen = () => {
        // Send token strictly inside message frame (never query string)
        ws.send(JSON.stringify({ type: 'auth', payload: { token } }));
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data as string) as {
            type?: string;
            payload?: Record<string, unknown>;
          };
          if (!msg.type || !msg.payload) return;

          switch (msg.type) {
            case 'auth:ok': {
              reconnectAttemptRef.current = 0;
              setConnectionState('connected');
              const onlineIds = Array.isArray(msg.payload.onlineUserIds)
                ? (msg.payload.onlineUserIds as string[])
                : [];
              cbRef.current.onPresenceUpdate(onlineIds);
              if (Array.isArray(msg.payload.activeFloors)) {
                for (const fl of msg.payload.activeFloors as ActiveFloorLock[]) {
                  cbRef.current.onFloorUpdate(fl.channelId, fl);
                }
              }
              cbRef.current.onChannelOrActivityChange();
              break;
            }
            case 'presence:update': {
              const onlineIds = Array.isArray(msg.payload.onlineUserIds)
                ? (msg.payload.onlineUserIds as string[])
                : [];
              cbRef.current.onPresenceUpdate(onlineIds);
              break;
            }
            case 'ptt:floor': {
              const channelId = String(msg.payload.channelId || '');
              const floor = (msg.payload.floor as ActiveFloorLock | null) ?? null;
              const pttEvent = msg.payload.event as PttEvent | undefined;
              if (channelId) {
                cbRef.current.onFloorUpdate(channelId, floor, pttEvent);
              }
              break;
            }
            case 'ptt:denied': {
              cbRef.current.onPttDenied(
                String(msg.payload.channelId || ''),
                String(msg.payload.error || 'Channel busy'),
                (msg.payload.currentSpeaker as ActiveFloorLock | null) ?? null
              );
              break;
            }
            case 'emergency:created': {
              cbRef.current.onEmergencyCreated(msg.payload.alert as EmergencyAlert);
              break;
            }
            case 'emergency:updated': {
              cbRef.current.onEmergencyUpdated(msg.payload.alert as EmergencyAlert);
              break;
            }
            case 'channel:update':
            case 'activity:update': {
              cbRef.current.onChannelOrActivityChange();
              break;
            }
            case 'session:revoked': {
              cbRef.current.onSessionRevoked(
                String(msg.payload.reason || 'Session ended.')
              );
              break;
            }
            default:
              break;
          }
        } catch {
          // ignore malformed messages
        }
      };

      ws.onclose = (ev) => {
        wsRef.current = null;
        if (disposedRef.current || ev.code === 4003) {
          setConnectionState('offline');
          return;
        }
        setConnectionState('reconnecting');
        const delay = Math.min(10_000, 1000 * Math.pow(1.6, reconnectAttemptRef.current));
        reconnectAttemptRef.current += 1;
        reconnectTimerRef.current = setTimeout(connect, delay);
      };

      ws.onerror = () => {
        ws.close();
      };
    };

    connect();

    const pingInterval = setInterval(() => {
      send('ping');
    }, 25_000);

    return () => {
      disposedRef.current = true;
      clearInterval(pingInterval);
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [enabled, send]);

  return { connectionState, send };
}

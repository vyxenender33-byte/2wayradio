import crypto from 'crypto';

// Standards-compliant LiveKit HS256 JWT token generator.
// Keeps LIVEKIT_API_SECRET strictly server-side; returns setup guidance when unset.

export interface LiveKitTokenResult {
  configured: boolean;
  url: string | null;
  roomName: string;
  token: string | null;
  expiresAt: string | null;
  canPublish: boolean;
  canSubscribe: boolean;
  setupMessage?: string;
}

export function isLiveKitConfigured(): boolean {
  return Boolean(
    process.env.LIVEKIT_URL?.trim() &&
      process.env.LIVEKIT_API_KEY?.trim() &&
      process.env.LIVEKIT_API_SECRET?.trim()
  );
}

function base64UrlEncode(input: Buffer | string): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

export function createLiveKitAudioToken(params: {
  roomName: string;
  identity: string;
  participantName: string;
  metadata: Record<string, string>;
  canPublish: boolean;
  canSubscribe: boolean;
  ttlSeconds?: number;
}): LiveKitTokenResult {
  const url = process.env.LIVEKIT_URL?.trim() || null;
  const apiKey = process.env.LIVEKIT_API_KEY?.trim() || '';
  const apiSecret = process.env.LIVEKIT_API_SECRET?.trim() || '';

  if (!url || !apiKey || !apiSecret) {
    return {
      configured: false,
      url: null,
      roomName: params.roomName,
      token: null,
      expiresAt: null,
      canPublish: params.canPublish,
      canSubscribe: params.canSubscribe,
      setupMessage:
        'LiveKit WebRTC SFU credentials are not configured on the server. Set LIVEKIT_URL, LIVEKIT_API_KEY, and LIVEKIT_API_SECRET to enable real audio streaming. PTT floor control signaling remains active.',
    };
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const expSec = nowSec + (params.ttlSeconds ?? 3600);

  const header = { alg: 'HS256', typ: 'JWT' };
  const payload = {
    iss: apiKey,
    sub: params.identity,
    name: params.participantName,
    nbf: nowSec - 5,
    exp: expSec,
    jti: crypto.randomUUID(),
    metadata: JSON.stringify(params.metadata),
    video: {
      room: params.roomName,
      roomJoin: true,
      canPublish: params.canPublish,
      canSubscribe: params.canSubscribe,
      canPublishData: true,
      canPublishSources: params.canPublish ? ['microphone'] : [],
    },
  };

  const encodedHeader = base64UrlEncode(JSON.stringify(header));
  const encodedPayload = base64UrlEncode(JSON.stringify(payload));
  const signingInput = `${encodedHeader}.${encodedPayload}`;
  const signature = crypto
    .createHmac('sha256', apiSecret)
    .update(signingInput)
    .digest();

  return {
    configured: true,
    url,
    roomName: params.roomName,
    token: `${signingInput}.${base64UrlEncode(signature)}`,
    expiresAt: new Date(expSec * 1000).toISOString(),
    canPublish: params.canPublish,
    canSubscribe: params.canSubscribe,
  };
}

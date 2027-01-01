import 'dotenv/config';
import http from 'http';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import express, { type Request, type Response, type NextFunction } from 'express';
import { WebSocketServer, WebSocket } from 'ws';
import { z } from 'zod';
import { createServer as createViteServer } from 'vite';
import { store, type StoredProfile } from './server/store.ts';
import {
  canManageSite,
  createRateLimiter,
  generateSessionToken,
  hashPassword,
  hashToken,
  isAdminRole,
  isApprovedStatus,
  isSupervisorOrAbove,
  safeCompare,
  sanitizeText,
  verifyPassword,
} from './server/security.ts';
import { createLiveKitAudioToken, isLiveKitConfigured } from './server/livekit.ts';
import { createRfAdapter } from './server/rfAdapter.ts';
import {
  createSupabaseAuthClient,
  getSupabaseAdmin,
  isSupabaseServerConfigured,
  verifySupabaseJwt,
} from './server/supabaseClient.ts';
import { supabaseRepo } from './server/supabaseRepo.ts';
import type {
  ActiveFloorLock,
  AccountStatus,
  AppRole,
  ChannelType,
  ChannelWithMeta,
  DashboardSummary,
  GatewayProtocol,
  Profile,
} from './src/shared/types.ts';

// ---------------------------------------------------------------------------
// Authenticated Request Context (works for BOTH Supabase Auth & Local Store)
// ---------------------------------------------------------------------------
interface AuthedRequest extends Request {
  user?: Profile;
  sessionTokenHash?: string;
}

const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const useSupabase = () => isSupabaseServerConfigured();

function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  return token.length >= 20 ? token : null;
}

async function resolveProfileFromToken(
  rawToken: string
): Promise<{ profile: Profile; tokenHash: string } | null> {
  if (useSupabase()) {
    const verified = await verifySupabaseJwt(rawToken);
    if (!verified) return null;
    const profile = await supabaseRepo.getProfileById(verified.userId);
    if (!profile) return null;
    return { profile, tokenHash: hashToken(rawToken) };
  }

  const tokenHash = hashToken(rawToken);
  const now = Date.now();
  const session = store.db.sessions.find(
    (s) => s.tokenHash === tokenHash && new Date(s.expiresAt).getTime() > now
  );
  if (!session) return null;
  const profile = store.db.profiles.find((p) => p.id === session.profileId);
  if (!profile) return null;
  return { profile: store.stripSensitive(profile), tokenHash };
}

function revokeUserSessionsAndDisconnect(profileId: string): void {
  if (!useSupabase()) {
    store.db.sessions = store.db.sessions.filter((s) => s.profileId !== profileId);
  }
  for (const [ws, client] of wsClients.entries()) {
    if (client.profileId === profileId) {
      try {
        ws.send(
          JSON.stringify({
            type: 'session:revoked',
            payload: { reason: 'Account status changed or session ended.' },
          })
        );
        ws.close(4003, 'Session revoked');
      } catch {
        // ignore closed sockets
      }
      wsClients.delete(ws);
    }
  }
  for (const [channelId, lock] of activeFloors.entries()) {
    if (lock.speakerProfileId === profileId) {
      void releaseFloorLock(channelId, profileId, 'connection_lost');
    }
  }
}

async function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): Promise<void> {
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  const found = await resolveProfileFromToken(token);
  if (!found) {
    res.status(401).json({ error: 'Invalid or expired session.' });
    return;
  }
  req.user = found.profile;
  req.sessionTokenHash = found.tokenHash;
  next();
}

function requireApproved(req: AuthedRequest, res: Response, next: NextFunction): void {
  if (!req.user) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  if (!isApprovedStatus(req.user.status)) {
    res.status(403).json({
      error: `Account status is "${req.user.status}". Only administrator-approved accounts can access radio operations.`,
    });
    return;
  }
  next();
}

function requireAdmin(req: AuthedRequest, res: Response, next: NextFunction): void {
  if (!req.user || !isApprovedStatus(req.user.status) || !isAdminRole(req.user.roleKey)) {
    res.status(403).json({ error: 'Administrator privileges required.' });
    return;
  }
  next();
}

function requireSupervisorOrAbove(req: AuthedRequest, res: Response, next: NextFunction): void {
  if (!req.user || !isApprovedStatus(req.user.status) || !isSupervisorOrAbove(req.user.roleKey)) {
    res.status(403).json({ error: 'Supervisor or administrator privileges required.' });
    return;
  }
  next();
}

// ---------------------------------------------------------------------------
// Real-Time Presence & Server-Authoritative PTT Floor Control State
// ---------------------------------------------------------------------------
interface WsClientState {
  profileId: string;
  roleKey: AppRole;
  siteIds: string[];
  activeChannelId: string | null;
  connectedAt: string;
}

const wsClients = new Map<WebSocket, WsClientState>();
const activeFloors = new Map<string, ActiveFloorLock>();
const floorTimers = new Map<string, ReturnType<typeof setTimeout>>();

function getOnlineUserIds(): Set<string> {
  const ids = new Set<string>();
  for (const state of wsClients.values()) {
    ids.add(state.profileId);
  }
  return ids;
}

async function canUserAccessChannel(user: Profile, channelId: string): Promise<boolean> {
  if (!isApprovedStatus(user.status)) return false;
  if (useSupabase()) {
    const org = await supabaseRepo.getPrimaryOrganization();
    const channels = await supabaseRepo.listChannelsRaw(org.id);
    const channel = channels.find((c) => c.id === channelId);
    if (!channel || channel.status === 'archived') return false;
    if (user.roleKey === 'super_admin') return true;
    if (user.roleKey === 'site_admin' && user.assignedSiteIds.includes(channel.siteId)) {
      return true;
    }
    const mem = await supabaseRepo.getChannelMembership(channelId, user.id);
    return Boolean(mem?.canSubscribe);
  }

  const channel = store.db.channels.find((c) => c.id === channelId);
  if (!channel || channel.status === 'archived') return false;
  if (user.roleKey === 'super_admin') return true;
  if (user.roleKey === 'site_admin' && user.assignedSiteIds.includes(channel.siteId)) {
    return true;
  }
  return store.db.channelMembers.some(
    (cm) => cm.channelId === channelId && cm.profileId === user.id && cm.canSubscribe
  );
}

async function canUserPublishChannel(user: Profile, channelId: string): Promise<boolean> {
  if (!isApprovedStatus(user.status)) return false;
  if (useSupabase()) {
    const org = await supabaseRepo.getPrimaryOrganization();
    const channels = await supabaseRepo.listChannelsRaw(org.id);
    const channel = channels.find((c) => c.id === channelId);
    if (!channel || channel.status !== 'active') return false;
    if (user.roleKey === 'super_admin') return true;
    if (user.roleKey === 'site_admin' && user.assignedSiteIds.includes(channel.siteId)) {
      return true;
    }
    const mem = await supabaseRepo.getChannelMembership(channelId, user.id);
    return Boolean(mem?.canPublish);
  }

  const channel = store.db.channels.find((c) => c.id === channelId);
  if (!channel || channel.status !== 'active') return false;
  if (user.roleKey === 'super_admin') return true;
  if (user.roleKey === 'site_admin' && user.assignedSiteIds.includes(channel.siteId)) {
    return true;
  }
  return store.db.channelMembers.some(
    (cm) => cm.channelId === channelId && cm.profileId === user.id && cm.canPublish
  );
}

function broadcastToAuthorized(
  type: string,
  payload: unknown,
  filter?: (client: WsClientState) => boolean
): void {
  const message = JSON.stringify({ type, payload });
  for (const [ws, client] of wsClients.entries()) {
    if (ws.readyState !== WebSocket.OPEN) continue;
    if (!filter || filter(client)) {
      ws.send(message);
    }
  }
}

function broadcastPresence(): void {
  broadcastToAuthorized('presence:update', {
    onlineUserIds: Array.from(getOnlineUserIds()),
  });
}

async function acquireFloorLock(
  user: Profile,
  channelId: string,
  preempt = false
): Promise<
  | { ok: true; floor: ActiveFloorLock }
  | { ok: false; code: number; error: string; currentSpeaker?: ActiveFloorLock }
> {
  const canPublish = await canUserPublishChannel(user, channelId);
  if (!canPublish) {
    return {
      ok: false,
      code: 403,
      error: 'You are not authorized to transmit on this channel.',
    };
  }

  let maxSeconds = 45;
  if (useSupabase()) {
    const org = await supabaseRepo.getPrimaryOrganization();
    const channels = await supabaseRepo.listChannelsRaw(org.id);
    const ch = channels.find((c) => c.id === channelId);
    if (!ch || ch.status !== 'active') {
      return { ok: false, code: 404, error: 'Channel is unavailable or archived.' };
    }
    maxSeconds = ch.maxTransmissionSeconds;
  } else {
    const ch = store.db.channels.find((c) => c.id === channelId);
    if (!ch || ch.status !== 'active') {
      return { ok: false, code: 404, error: 'Channel is unavailable or archived.' };
    }
    maxSeconds = ch.maxTransmissionSeconds;
  }

  const existing = activeFloors.get(channelId);
  if (existing && existing.speakerProfileId !== user.id) {
    if (preempt && user.roleKey === 'super_admin') {
      await releaseFloorLock(channelId, existing.speakerProfileId, 'emergency_preempt');
    } else {
      if (useSupabase()) {
        await supabaseRepo.addPttEvent({
          sessionId: existing.sessionId,
          channelId,
          actorProfileId: user.id,
          eventType: 'floor_denied_busy',
          details: `Channel busy (${existing.speakerName} transmitting)`,
        });
      } else {
        store.addPttEvent({
          sessionId: existing.sessionId,
          channelId,
          actorProfileId: user.id,
          actorName: user.fullName,
          eventType: 'floor_denied_busy',
          details: `Channel busy (${existing.speakerName} transmitting)`,
        });
        store.save();
      }
      return {
        ok: false,
        code: 409,
        error: `Channel busy — ${existing.speakerName} (${existing.speakerEmployeeId}) is speaking.`,
        currentSpeaker: existing,
      };
    }
  }

  if (existing && existing.speakerProfileId === user.id) {
    return { ok: true, floor: existing };
  }

  let floor: ActiveFloorLock;
  if (useSupabase()) {
    const dbRes = await supabaseRepo.openPttSession(channelId, user, maxSeconds);
    if (!dbRes.ok) {
      return {
        ok: false,
        code: dbRes.reason === 'busy' ? 409 : 500,
        error:
          dbRes.reason === 'busy'
            ? 'Channel is currently locked by another speaker.'
            : 'Unable to acquire channel floor lock.',
      };
    }
    floor = dbRes.floor;
    await supabaseRepo.addPttEvent({
      sessionId: floor.sessionId,
      channelId,
      actorProfileId: user.id,
      eventType: 'floor_granted',
      details: `${user.fullName} started transmitting`,
    });
  } else {
    const nowMs = Date.now();
    floor = {
      sessionId: crypto.randomUUID(),
      channelId,
      speakerProfileId: user.id,
      speakerName: user.fullName,
      speakerEmployeeId: user.employeeId,
      speakerRole: user.roleKey,
      transport: isLiveKitConfigured() ? 'livekit_webrtc' : 'signaling_only',
      startedAt: new Date(nowMs).toISOString(),
      leaseExpiresAt: new Date(nowMs + maxSeconds * 1000).toISOString(),
    };
    store.addPttEvent({
      sessionId: floor.sessionId,
      channelId,
      actorProfileId: user.id,
      actorName: user.fullName,
      eventType: 'floor_granted',
      details: `${user.fullName} started transmitting`,
    });
    store.save();
  }

  activeFloors.set(channelId, floor);
  const existingTimer = floorTimers.get(channelId);
  if (existingTimer) clearTimeout(existingTimer);
  const timer = setTimeout(() => {
    void releaseFloorLock(channelId, user.id, 'floor_timeout');
  }, maxSeconds * 1000);
  timer.unref?.();
  floorTimers.set(channelId, timer);

  broadcastToAuthorized('ptt:floor', { channelId, floor });
  return { ok: true, floor };
}

async function releaseFloorLock(
  channelId: string,
  requesterProfileId: string,
  reason:
    | 'floor_released'
    | 'floor_timeout'
    | 'connection_lost'
    | 'emergency_preempt' = 'floor_released'
): Promise<boolean> {
  const existing = activeFloors.get(channelId);
  if (!existing) return false;

  let isSuper = false;
  if (useSupabase()) {
    const reqProfile = await supabaseRepo.getProfileById(requesterProfileId);
    isSuper = reqProfile?.roleKey === 'super_admin';
  } else {
    isSuper =
      store.db.profiles.find((p) => p.id === requesterProfileId)?.roleKey === 'super_admin';
  }

  if (existing.speakerProfileId !== requesterProfileId && !isSuper) {
    return false;
  }

  activeFloors.delete(channelId);
  const timer = floorTimers.get(channelId);
  if (timer) {
    clearTimeout(timer);
    floorTimers.delete(channelId);
  }

  if (useSupabase()) {
    await supabaseRepo.closePttSession(channelId, reason);
    await supabaseRepo.addPttEvent({
      sessionId: existing.sessionId,
      channelId,
      actorProfileId: requesterProfileId,
      eventType: reason,
      details: reason,
    });
  } else {
    store.addPttEvent({
      sessionId: existing.sessionId,
      channelId,
      actorProfileId: requesterProfileId,
      actorName: existing.speakerName,
      eventType: reason,
      details: reason,
    });
    store.save();
  }

  broadcastToAuthorized('ptt:floor', { channelId, floor: null });
  return true;
}

function buildLocalChannelWithMeta(channelId: string, includeMembers: boolean): ChannelWithMeta | null {
  const ch = store.db.channels.find((c) => c.id === channelId);
  if (!ch) return null;
  const onlineIds = getOnlineUserIds();
  const cms = store.db.channelMembers.filter((m) => m.channelId === ch.id);
  const members = includeMembers
    ? cms
        .map((cm) => {
          const p = store.db.profiles.find((x) => x.id === cm.profileId);
          if (!p) return null;
          return {
            profileId: p.id,
            fullName: p.fullName,
            employeeId: p.employeeId,
            roleKey: p.roleKey,
            status: p.status,
            canPublish: cm.canPublish,
            canSubscribe: cm.canSubscribe,
            online: onlineIds.has(p.id),
          };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null)
    : [];

  return {
    ...ch,
    memberCount: cms.length,
    members,
    activeFloor: activeFloors.get(ch.id) ?? null,
  };
}

// ---------------------------------------------------------------------------
// Zod Validation Schemas
// ---------------------------------------------------------------------------
const bootstrapSchema = z.object({
  fullName: z.string().min(2).max(120),
  email: z.string().email().max(180),
  password: z.string().min(8).max(128),
  employeeId: z.string().min(2).max(40),
  phone: z.string().min(4).max(40).optional().default(''),
  companyName: z.string().min(2).max(120),
  bootstrapSecret: z.string().optional(),
});

const loginSchema = z.object({
  email: z.string().email().max(180),
  password: z.string().min(1).max(128),
});

const registerSchema = z.object({
  fullName: z.string().min(2).max(120),
  email: z.string().email().max(180),
  password: z.string().min(8).max(128),
  employeeId: z.string().min(2).max(40),
  phone: z.string().min(4).max(40),
  companyName: z.string().min(2).max(120),
  siteId: z.string().min(1).max(80),
});

const statusUpdateSchema = z.object({
  status: z.enum(['approved', 'suspended', 'revoked', 'deactivated', 'pending']),
  reason: z.string().max(240).optional(),
});

const roleUpdateSchema = z.object({
  roleKey: z.enum(['super_admin', 'site_admin', 'supervisor', 'worker']),
  assignedSiteIds: z.array(z.string().min(1)).min(1),
  primarySiteId: z.string().min(1),
});

const channelCreateSchema = z.object({
  name: z.string().min(2).max(80),
  code: z.string().min(2).max(24),
  description: z.string().max(300).optional().default(''),
  siteId: z.string().min(1),
  channelType: z.enum([
    'general',
    'engineering',
    'safety',
    'security',
    'logistics',
    'emergency',
    'private',
  ]),
  maxTransmissionSeconds: z.number().int().min(5).max(180).optional().default(45),
  rfMappedFrequency: z.string().max(60).nullable().optional().default(null),
});

const channelPatchSchema = z.object({
  name: z.string().min(2).max(80).optional(),
  description: z.string().max(300).optional(),
  status: z.enum(['active', 'muted', 'archived']).optional(),
  channelType: z
    .enum(['general', 'engineering', 'safety', 'security', 'logistics', 'emergency', 'private'])
    .optional(),
  maxTransmissionSeconds: z.number().int().min(5).max(180).optional(),
  rfMappedFrequency: z.string().max(60).nullable().optional(),
});

const memberAssignSchema = z.object({
  profileId: z.string().min(1),
  canPublish: z.boolean().optional().default(true),
  canSubscribe: z.boolean().optional().default(true),
});

const deviceCreateSchema = z.object({
  label: z.string().min(2).max(100),
  platform: z.enum(['web', 'android', 'ios', 'rf_handset', 'rf_gateway']),
  hardwareIdentifier: z.string().min(3).max(100),
  profileId: z.string().nullable().optional().default(null),
  siteId: z.string().nullable().optional().default(null),
  firmwareVersion: z.string().max(40).nullable().optional().default(null),
});

const emergencyCreateSchema = z.object({
  channelId: z.string().nullable().optional().default(null),
  message: z.string().min(3).max(500),
  locationNote: z.string().max(200).nullable().optional().default(null),
});

const emergencyUpdateSchema = z.object({
  status: z.enum(['acknowledged', 'resolved']),
  resolutionNote: z.string().max(300).optional(),
});

const siteCreateSchema = z.object({
  name: z.string().min(2).max(120),
  code: z.string().min(2).max(24),
  location: z.string().min(2).max(180),
});

const gatewayCreateSchema = z.object({
  name: z.string().min(2).max(100),
  siteId: z.string().min(1),
  protocol: z.enum(['dmr_tier2', 'dmr_tier3', 'p25', 'tetra', 'lora_mesh', 'analog_roip']),
  vendorModel: z.string().max(120).nullable().optional().default(null),
  endpointUri: z.string().max(240).nullable().optional().default(null),
  mappedChannelId: z.string().nullable().optional().default(null),
  rfFrequencyLabel: z.string().max(80).nullable().optional().default(null),
  note: z.string().max(300).optional().default('Pending physical RF hardware integration.'),
});

function asyncRoute(
  fn: (req: AuthedRequest, res: Response, next: NextFunction) => Promise<void>
) {
  return (req: AuthedRequest, res: Response, next: NextFunction) => {
    fn(req, res, next).catch((err) => {
      console.error('API route error:', err);
      const msg = err instanceof Error ? err.message : 'Internal server error.';
      if (msg.startsWith('CONFLICT:')) {
        res.status(409).json({ error: msg.slice(9) });
        return;
      }
      res.status(500).json({ error: msg });
    });
  };
}

// ---------------------------------------------------------------------------
// App Initialization
// ---------------------------------------------------------------------------
async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '256kb' }));

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-XSS-Protection', '0');
    next();
  });

  const authLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 20, keyPrefix: 'auth' });
  const pttLimiter = createRateLimiter({ windowMs: 10_000, maxRequests: 30, keyPrefix: 'ptt' });
  const emergencyLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 8, keyPrefix: 'emg' });

  // ----- Public Status & Sites -----
  app.get(
    '/api/system/status',
    asyncRoute(async (_req, res) => {
      const sbReady = useSupabase();
      const initialized = sbReady
        ? await supabaseRepo.hasSuperAdmin()
        : store.hasSuperAdmin();
      res.json({
        initialized,
        supabaseConfigured: sbReady,
        livekitConfigured: isLiveKitConfigured(),
        livekitUrl: isLiveKitConfigured() ? process.env.LIVEKIT_URL?.trim() ?? null : null,
        rfGatewayEnvConfigured: Boolean(process.env.RF_GATEWAY_ENDPOINT?.trim()),
        activeStoreMode: sbReady ? 'supabase_external' : 'server_local_persistent',
      });
    })
  );

  app.get(
    '/api/meta/sites',
    asyncRoute(async (_req, res) => {
      if (useSupabase()) {
        const org = await supabaseRepo.getPrimaryOrganization();
        const sites = await supabaseRepo.listSites(org.id);
        res.json({
          organizationName: org.name,
          sites: sites
            .filter((s) => s.active)
            .map((s) => ({ id: s.id, name: s.name, code: s.code, location: s.location })),
        });
        return;
      }
      res.json({
        organizationName: store.db.organization.name,
        sites: store.db.sites
          .filter((s) => s.active)
          .map((s) => ({ id: s.id, name: s.name, code: s.code, location: s.location })),
      });
    })
  );

  // ----- First-Run Super Admin Bootstrap -----
  app.post(
    '/api/auth/bootstrap',
    authLimiter,
    asyncRoute(async (req, res) => {
      const parsed = bootstrapSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'Please complete all required fields with a valid email and 8+ character password.',
        });
        return;
      }
      const envSecret = process.env.ADMIN_BOOTSTRAP_SECRET?.trim();
      if (envSecret && (!parsed.data.bootstrapSecret || !safeCompare(parsed.data.bootstrapSecret, envSecret))) {
        res.status(403).json({ error: 'Invalid bootstrap authorization passcode.' });
        return;
      }

      if (useSupabase()) {
        if (await supabaseRepo.hasSuperAdmin()) {
          res.status(409).json({ error: 'System is already initialized. Please sign in.' });
          return;
        }
        const org = await supabaseRepo.getPrimaryOrganization();
        const sites = await supabaseRepo.listSites(org.id);
        const primarySite = sites[0];
        if (!primarySite) {
          res.status(500).json({ error: 'No construction site found in Supabase. Run the setup SQL first.' });
          return;
        }
        const admin = getSupabaseAdmin();
        const email = parsed.data.email.trim().toLowerCase();
        const { data: created, error: createErr } = await admin.auth.admin.createUser({
          email,
          password: parsed.data.password,
          email_confirm: true,
        });
        if (createErr || !created.user) {
          res.status(400).json({ error: createErr?.message || 'Unable to create auth user in Supabase.' });
          return;
        }
        const now = new Date().toISOString();
        const profile = await supabaseRepo.createProfileWithMembership({
          id: created.user.id,
          organizationId: org.id,
          primarySiteId: primarySite.id,
          assignedSiteIds: sites.map((s) => s.id),
          email,
          fullName: sanitizeText(parsed.data.fullName, 120),
          employeeId: sanitizeText(parsed.data.employeeId, 40).toUpperCase(),
          phone: sanitizeText(parsed.data.phone, 40),
          companyName: sanitizeText(parsed.data.companyName, 120),
          roleKey: 'super_admin',
          status: 'approved',
          approvedAt: now,
        });
        const channels = await supabaseRepo.listChannelsRaw(org.id);
        for (const ch of channels) {
          await supabaseRepo.assignChannelMember({
            channelId: ch.id,
            profileId: profile.id,
            canPublish: true,
            canSubscribe: true,
            assignedBy: profile.id,
          });
        }
        await supabaseRepo.addAuditLog({
          organizationId: org.id,
          siteId: null,
          actorProfileId: profile.id,
          actorEmail: profile.email,
          action: 'system.bootstrap_super_admin',
          targetType: 'profile',
          targetId: profile.id,
          details: { employeeId: profile.employeeId },
        });
        const authClient = createSupabaseAuthClient();
        const { data: sessionData, error: loginErr } = await authClient.auth.signInWithPassword({
          email,
          password: parsed.data.password,
        });
        if (loginErr || !sessionData.session) {
          res.status(201).json({ message: 'Super Admin created. Please sign in.' });
          return;
        }
        res.status(201).json({ token: sessionData.session.access_token, profile });
        return;
      }

      if (store.hasSuperAdmin()) {
        res.status(409).json({ error: 'System is already initialized. Please sign in.' });
        return;
      }
      const profile = store.bootstrapSuperAdmin({
        fullName: sanitizeText(parsed.data.fullName, 120),
        email: parsed.data.email.trim().toLowerCase(),
        password: parsed.data.password,
        employeeId: sanitizeText(parsed.data.employeeId, 40),
        phone: sanitizeText(parsed.data.phone, 40),
        companyName: sanitizeText(parsed.data.companyName, 120),
      });
      const token = generateSessionToken();
      store.db.sessions.push({
        tokenHash: hashToken(token),
        profileId: profile.id,
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + SESSION_TTL_MS).toISOString(),
      });
      store.save();
      res.status(201).json({ token, profile: store.stripSensitive(profile) });
    })
  );

  // ----- Auth: Login, Register, Logout, Me -----
  app.post(
    '/api/auth/login',
    authLimiter,
    asyncRoute(async (req, res) => {
      const parsed = loginSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Enter a valid email and password.' });
        return;
      }
      const email = parsed.data.email.trim().toLowerCase();

      if (useSupabase()) {
        const authClient = createSupabaseAuthClient();
        const { data, error } = await authClient.auth.signInWithPassword({
          email,
          password: parsed.data.password,
        });
        if (error || !data.session || !data.user) {
          res.status(401).json({ error: 'Invalid email or password.' });
          return;
        }
        const profile = await supabaseRepo.getProfileById(data.user.id);
        if (!profile) {
          res.status(403).json({
            error: 'No employee profile linked to this login. Contact your administrator.',
          });
          return;
        }
        await supabaseRepo.updateProfileLastSeen(profile.id);
        res.json({ token: data.session.access_token, profile });
        return;
      }

      const profile = store.db.profiles.find((p) => p.email === email);
      if (!profile || !verifyPassword(parsed.data.password, profile.passwordHash)) {
        store.addAudit({
          siteId: profile?.primarySiteId ?? null,
          actorProfileId: profile?.id ?? null,
          actorEmail: email,
          actorName: profile?.fullName ?? null,
          action: 'auth.login_failed',
          targetType: 'auth',
          targetId: profile?.id ?? null,
          details: { reason: 'invalid_credentials' },
        });
        store.save();
        res.status(401).json({ error: 'Invalid email or password.' });
        return;
      }
      profile.lastSeenAt = new Date().toISOString();
      const token = generateSessionToken();
      store.db.sessions.push({
        tokenHash: hashToken(token),
        profileId: profile.id,
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + SESSION_TTL_MS).toISOString(),
      });
      store.save();
      res.json({ token, profile: store.stripSensitive(profile) });
    })
  );

  app.post(
    '/api/auth/register',
    authLimiter,
    asyncRoute(async (req, res) => {
      const parsed = registerSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'All registration fields are required (password minimum 8 characters).',
        });
        return;
      }
      const email = parsed.data.email.trim().toLowerCase();
      const empId = sanitizeText(parsed.data.employeeId, 40).toUpperCase();

      if (useSupabase()) {
        const org = await supabaseRepo.getPrimaryOrganization();
        const sites = await supabaseRepo.listSites(org.id);
        const site = sites.find((s) => s.id === parsed.data.siteId && s.active);
        if (!site) {
          res.status(400).json({ error: 'Please select a valid construction site.' });
          return;
        }
        const admin = getSupabaseAdmin();
        const { data: created, error: createErr } = await admin.auth.admin.createUser({
          email,
          password: parsed.data.password,
          email_confirm: true,
        });
        if (createErr || !created.user) {
          res.status(409).json({ error: createErr?.message || 'Unable to register account.' });
          return;
        }
        try {
          const newProfile = await supabaseRepo.createProfileWithMembership({
            id: created.user.id,
            organizationId: org.id,
            primarySiteId: site.id,
            assignedSiteIds: [site.id],
            email,
            fullName: sanitizeText(parsed.data.fullName, 120),
            employeeId: empId,
            phone: sanitizeText(parsed.data.phone, 40),
            companyName: sanitizeText(parsed.data.companyName, 120),
            roleKey: 'worker',
            status: 'pending',
          });
          await supabaseRepo.addAuditLog({
            organizationId: org.id,
            siteId: site.id,
            actorProfileId: newProfile.id,
            actorEmail: email,
            action: 'user.registered_pending',
            targetType: 'profile',
            targetId: newProfile.id,
            details: { employeeId: empId, siteName: site.name },
          });
        } catch (err) {
          await admin.auth.admin.deleteUser(created.user.id);
          throw err;
        }
        broadcastToAuthorized('activity:update', { type: 'user_registered', siteId: site.id });
        res.status(201).json({
          message:
            'Registration submitted. Your account is pending administrator approval before radio access is enabled.',
          status: 'pending',
        });
        return;
      }

      if (store.db.profiles.some((p) => p.email === email)) {
        res.status(409).json({ error: 'An account with this email already exists.' });
        return;
      }
      if (store.db.profiles.some((p) => p.employeeId.toUpperCase() === empId)) {
        res.status(409).json({ error: 'This Employee ID is already registered.' });
        return;
      }
      const site = store.db.sites.find((s) => s.id === parsed.data.siteId && s.active);
      if (!site) {
        res.status(400).json({ error: 'Please select a valid construction site.' });
        return;
      }
      const now = new Date().toISOString();
      const newProfile: StoredProfile = {
        id: crypto.randomUUID(),
        organizationId: store.db.organization.id,
        primarySiteId: site.id,
        assignedSiteIds: [site.id],
        email,
        passwordHash: hashPassword(parsed.data.password),
        fullName: sanitizeText(parsed.data.fullName, 120),
        employeeId: empId,
        phone: sanitizeText(parsed.data.phone, 40),
        companyName: sanitizeText(parsed.data.companyName, 120),
        roleKey: 'worker',
        status: 'pending',
        approvedBy: null,
        approvedAt: null,
        suspendedReason: null,
        lastSeenAt: null,
        createdAt: now,
        updatedAt: now,
      };
      store.db.profiles.push(newProfile);
      store.addAudit({
        siteId: site.id,
        actorProfileId: newProfile.id,
        actorEmail: newProfile.email,
        actorName: newProfile.fullName,
        action: 'user.registered_pending',
        targetType: 'profile',
        targetId: newProfile.id,
        details: { employeeId: empId, siteName: site.name, company: newProfile.companyName },
      });
      store.save();
      broadcastToAuthorized('activity:update', { type: 'user_registered', siteId: site.id });
      res.status(201).json({
        message:
          'Registration submitted. Your account is pending administrator approval before radio access is enabled.',
        status: 'pending',
      });
    })
  );

  app.post(
    '/api/auth/logout',
    requireAuth,
    asyncRoute(async (req: AuthedRequest, res) => {
      if (!useSupabase() && req.sessionTokenHash) {
        store.db.sessions = store.db.sessions.filter((s) => s.tokenHash !== req.sessionTokenHash);
        store.save();
      }
      if (req.user) {
        for (const [channelId, lock] of activeFloors.entries()) {
          if (lock.speakerProfileId === req.user.id) {
            await releaseFloorLock(channelId, req.user.id, 'connection_lost');
          }
        }
      }
      res.json({ ok: true });
    })
  );

  app.get(
    '/api/auth/me',
    requireAuth,
    asyncRoute(async (req: AuthedRequest, res) => {
      const user = req.user!;
      const approved = isApprovedStatus(user.status);
      const onlineIds = getOnlineUserIds();

      if (useSupabase()) {
        const org = await supabaseRepo.getPrimaryOrganization();
        const [sites, roles, allEmergencies] = await Promise.all([
          supabaseRepo.listSites(org.id),
          supabaseRepo.listRoles(),
          approved ? supabaseRepo.listEmergencies(org.id) : Promise.resolve([]),
        ]);
        const channels = approved
          ? await supabaseRepo.listChannelsWithMeta(
              org.id,
              onlineIds,
              activeFloors,
              (ch, memberIds) =>
                ch.status !== 'archived' &&
                (user.roleKey === 'super_admin' ||
                  (user.roleKey === 'site_admin' && user.assignedSiteIds.includes(ch.siteId)) ||
                  memberIds.includes(user.id))
            )
          : [];
        res.json({
          profile: user,
          organization: org,
          sites: sites.filter((s) => s.active),
          roles,
          channels,
          onlineUserIds: approved ? Array.from(onlineIds) : [],
          livekitConfigured: isLiveKitConfigured(),
          openEmergencies: allEmergencies.filter(
            (e) =>
              e.status !== 'resolved' &&
              (user.roleKey === 'super_admin' ||
                user.assignedSiteIds.includes(e.siteId) ||
                e.senderProfileId === user.id)
          ),
        });
        return;
      }

      const channels = approved
        ? store.db.channels
            .filter(
              (c) =>
                c.status !== 'archived' &&
                (user.roleKey === 'super_admin' ||
                  (user.roleKey === 'site_admin' && user.assignedSiteIds.includes(c.siteId)) ||
                  store.db.channelMembers.some(
                    (cm) => cm.channelId === c.id && cm.profileId === user.id && cm.canSubscribe
                  ))
            )
            .map((c) => buildLocalChannelWithMeta(c.id, true))
            .filter((x): x is ChannelWithMeta => x !== null)
        : [];
      res.json({
        profile: user,
        organization: store.db.organization,
        sites: store.db.sites.filter((s) => s.active),
        roles: store.db.roles,
        channels,
        onlineUserIds: approved ? Array.from(onlineIds) : [],
        livekitConfigured: isLiveKitConfigured(),
        openEmergencies: approved
          ? store.db.emergencyAlerts.filter(
              (e) =>
                e.status !== 'resolved' &&
                (user.roleKey === 'super_admin' ||
                  user.assignedSiteIds.includes(e.siteId) ||
                  e.senderProfileId === user.id)
            )
          : [],
      });
    })
  );

  // ----- Dashboard Summary -----
  app.get(
    '/api/dashboard/summary',
    requireAuth,
    requireApproved,
    requireSupervisorOrAbove,
    asyncRoute(async (req: AuthedRequest, res) => {
      const user = req.user!;
      const onlineIds = getOnlineUserIds();
      const isSuper = user.roleKey === 'super_admin';

      if (useSupabase()) {
        const org = await supabaseRepo.getPrimaryOrganization();
        const [profiles, channels, emergencies, devices, gateways, logs] = await Promise.all([
          supabaseRepo.listProfiles(org.id),
          supabaseRepo.listChannelsRaw(org.id),
          supabaseRepo.listEmergencies(org.id),
          supabaseRepo.listDevices(org.id),
          supabaseRepo.listGateways(org.id),
          isAdminRole(user.roleKey) ? supabaseRepo.listAuditLogs(org.id, 30) : Promise.resolve([]),
        ]);
        const scopedProfiles = isSuper
          ? profiles
          : profiles.filter((p) => p.assignedSiteIds.some((sid) => user.assignedSiteIds.includes(sid)));
        const scopedChannels = isSuper
          ? channels
          : channels.filter((c) => user.assignedSiteIds.includes(c.siteId));
        const scopedEmergencies = isSuper
          ? emergencies
          : emergencies.filter((e) => user.assignedSiteIds.includes(e.siteId));
        const activeFloorsList = Array.from(activeFloors.values()).filter((f) =>
          scopedChannels.some((c) => c.id === f.channelId)
        );
        const summary: DashboardSummary = {
          totalPersonnel: scopedProfiles.length,
          approvedPersonnel: scopedProfiles.filter((p) => p.status === 'approved').length,
          pendingApprovals: scopedProfiles.filter((p) => p.status === 'pending').length,
          suspendedAccounts: scopedProfiles.filter((p) => p.status === 'suspended').length,
          revokedAccounts: scopedProfiles.filter((p) => p.status === 'revoked').length,
          onlineUsers: scopedProfiles.filter((p) => onlineIds.has(p.id)).length,
          activeChannels: scopedChannels.filter((c) => c.status === 'active').length,
          totalChannels: scopedChannels.filter((c) => c.status !== 'archived').length,
          activeTransmissions: activeFloorsList.length,
          openEmergencies: scopedEmergencies.filter((e) => e.status !== 'resolved').length,
          activeDevices: devices.filter((d) => d.status === 'active').length,
          rfGatewaysCount: gateways.length,
          recentActivity: isSuper
            ? logs.slice(0, 12)
            : logs.filter((l) => l.siteId && user.assignedSiteIds.includes(l.siteId)).slice(0, 12),
          activeFloors: activeFloorsList,
        };
        res.json(summary);
        return;
      }

      const scopedProfiles = isSuper
        ? store.db.profiles
        : store.db.profiles.filter(
            (p) =>
              user.assignedSiteIds.includes(p.primarySiteId) ||
              p.assignedSiteIds.some((sid) => user.assignedSiteIds.includes(sid))
          );
      const scopedChannels = isSuper
        ? store.db.channels
        : store.db.channels.filter((c) => user.assignedSiteIds.includes(c.siteId));
      const scopedEmergencies = isSuper
        ? store.db.emergencyAlerts
        : store.db.emergencyAlerts.filter((e) => user.assignedSiteIds.includes(e.siteId));
      const scopedDevices = isSuper
        ? store.db.devices
        : store.db.devices.filter((d) => !d.siteId || user.assignedSiteIds.includes(d.siteId));
      const scopedGateways = isSuper
        ? store.db.radioGateways
        : store.db.radioGateways.filter((g) => user.assignedSiteIds.includes(g.siteId));
      const activeFloorsList = Array.from(activeFloors.values()).filter((f) =>
        scopedChannels.some((c) => c.id === f.channelId)
      );
      res.json({
        totalPersonnel: scopedProfiles.length,
        approvedPersonnel: scopedProfiles.filter((p) => p.status === 'approved').length,
        pendingApprovals: scopedProfiles.filter((p) => p.status === 'pending').length,
        suspendedAccounts: scopedProfiles.filter((p) => p.status === 'suspended').length,
        revokedAccounts: scopedProfiles.filter((p) => p.status === 'revoked').length,
        onlineUsers: scopedProfiles.filter((p) => onlineIds.has(p.id)).length,
        activeChannels: scopedChannels.filter((c) => c.status === 'active').length,
        totalChannels: scopedChannels.filter((c) => c.status !== 'archived').length,
        activeTransmissions: activeFloorsList.length,
        openEmergencies: scopedEmergencies.filter((e) => e.status !== 'resolved').length,
        activeDevices: scopedDevices.filter((d) => d.status === 'active').length,
        rfGatewaysCount: scopedGateways.length,
        recentActivity: isAdminRole(user.roleKey)
          ? (isSuper
              ? store.db.auditLogs
              : store.db.auditLogs.filter((a) => a.siteId && user.assignedSiteIds.includes(a.siteId))
            ).slice(0, 12)
          : [],
        activeFloors: activeFloorsList,
      });
    })
  );

  // ----- Sites -----
  app.get(
    '/api/sites',
    requireAuth,
    requireApproved,
    asyncRoute(async (req: AuthedRequest, res) => {
      const user = req.user!;
      if (useSupabase()) {
        const org = await supabaseRepo.getPrimaryOrganization();
        const all = await supabaseRepo.listSites(org.id);
        res.json({
          sites:
            user.roleKey === 'super_admin'
              ? all
              : all.filter((s) => user.assignedSiteIds.includes(s.id)),
        });
        return;
      }
      res.json({
        sites:
          user.roleKey === 'super_admin'
            ? store.db.sites
            : store.db.sites.filter((s) => user.assignedSiteIds.includes(s.id)),
      });
    })
  );

  app.post(
    '/api/sites',
    requireAuth,
    requireAdmin,
    asyncRoute(async (req: AuthedRequest, res) => {
      const user = req.user!;
      if (user.roleKey !== 'super_admin') {
        res.status(403).json({ error: 'Only Super Admins can create construction sites.' });
        return;
      }
      const parsed = siteCreateSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Provide site name, code, and location.' });
        return;
      }
      const code = sanitizeText(parsed.data.code, 24).toUpperCase();
      if (useSupabase()) {
        const org = await supabaseRepo.getPrimaryOrganization();
        const site = await supabaseRepo.createSite({
          organizationId: org.id,
          name: sanitizeText(parsed.data.name, 120),
          code,
          location: sanitizeText(parsed.data.location, 180),
        });
        await supabaseRepo.addAuditLog({
          organizationId: org.id,
          siteId: site.id,
          actorProfileId: user.id,
          actorEmail: user.email,
          action: 'site.created',
          targetType: 'site',
          targetId: site.id,
          details: { name: site.name, code: site.code },
        });
        res.status(201).json({ site });
        return;
      }
      if (store.db.sites.some((s) => s.code.toUpperCase() === code)) {
        res.status(409).json({ error: 'Site code already exists.' });
        return;
      }
      const site = {
        id: crypto.randomUUID(),
        organizationId: store.db.organization.id,
        name: sanitizeText(parsed.data.name, 120),
        code,
        location: sanitizeText(parsed.data.location, 180),
        active: true,
        createdAt: new Date().toISOString(),
      };
      store.db.sites.push(site);
      store.save();
      res.status(201).json({ site });
    })
  );

  // ----- Personnel -----
  app.get(
    '/api/personnel',
    requireAuth,
    requireApproved,
    requireSupervisorOrAbove,
    asyncRoute(async (req: AuthedRequest, res) => {
      const user = req.user!;
      const onlineIds = getOnlineUserIds();
      if (useSupabase()) {
        const org = await supabaseRepo.getPrimaryOrganization();
        const [profiles, cms] = await Promise.all([
          supabaseRepo.listProfiles(org.id),
          supabaseRepo.listChannelMembersRaw(),
        ]);
        const list =
          user.roleKey === 'super_admin'
            ? profiles
            : profiles.filter((p) => p.assignedSiteIds.some((sid) => user.assignedSiteIds.includes(sid)));
        res.json({
          personnel: list.map((p) => ({
            ...p,
            online: onlineIds.has(p.id),
            channelIds: cms.filter((m) => m.profile_id === p.id).map((m) => m.channel_id),
          })),
        });
        return;
      }

      const list =
        user.roleKey === 'super_admin'
          ? store.db.profiles
          : store.db.profiles.filter(
              (p) =>
                user.assignedSiteIds.includes(p.primarySiteId) ||
                p.assignedSiteIds.some((sid) => user.assignedSiteIds.includes(sid))
            );
      res.json({
        personnel: list.map((p) => ({
          ...store.stripSensitive(p),
          online: onlineIds.has(p.id),
          channelIds: store.db.channelMembers
            .filter((cm) => cm.profileId === p.id)
            .map((cm) => cm.channelId),
        })),
      });
    })
  );

  app.patch(
    '/api/personnel/:id/status',
    requireAuth,
    requireAdmin,
    asyncRoute(async (req: AuthedRequest, res) => {
      const actor = req.user!;
      const targetId = String(req.params.id);
      const parsed = statusUpdateSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid account status.' });
        return;
      }
      if (targetId === actor.id) {
        res.status(403).json({ error: 'You cannot change your own approval or account status.' });
        return;
      }

      if (useSupabase()) {
        const org = await supabaseRepo.getPrimaryOrganization();
        const target = await supabaseRepo.getProfileById(targetId);
        if (!target) {
          res.status(404).json({ error: 'Employee profile not found.' });
          return;
        }
        if (
          actor.roleKey !== 'super_admin' &&
          (target.roleKey === 'super_admin' ||
            !canManageSite(actor.roleKey, actor.assignedSiteIds, target.primarySiteId))
        ) {
          res.status(403).json({ error: 'You do not have permission to manage this account.' });
          return;
        }
        const updated = await supabaseRepo.updateProfileStatus(
          targetId,
          parsed.data.status,
          actor.id,
          parsed.data.reason ? sanitizeText(parsed.data.reason, 240) : undefined
        );
        if (parsed.data.status !== 'approved') revokeUserSessionsAndDisconnect(targetId);
        await supabaseRepo.addAuditLog({
          organizationId: org.id,
          siteId: target.primarySiteId || null,
          actorProfileId: actor.id,
          actorEmail: actor.email,
          action: `user.status_${parsed.data.status}`,
          targetType: 'profile',
          targetId,
          details: { previousStatus: target.status, newStatus: parsed.data.status },
        });
        broadcastToAuthorized('activity:update', { type: 'personnel_updated', profileId: targetId });
        res.json({ profile: updated });
        return;
      }

      const target = store.db.profiles.find((p) => p.id === targetId);
      if (!target) {
        res.status(404).json({ error: 'Employee profile not found.' });
        return;
      }
      if (
        actor.roleKey !== 'super_admin' &&
        (target.roleKey === 'super_admin' ||
          !canManageSite(actor.roleKey, actor.assignedSiteIds, target.primarySiteId))
      ) {
        res.status(403).json({ error: 'You do not have permission to manage this account.' });
        return;
      }
      const previousStatus: AccountStatus = target.status;
      target.status = parsed.data.status;
      target.updatedAt = new Date().toISOString();
      if (parsed.data.status === 'approved') {
        target.approvedBy = actor.id;
        target.approvedAt = target.updatedAt;
        target.suspendedReason = null;
      } else if (parsed.data.reason) {
        target.suspendedReason = sanitizeText(parsed.data.reason, 240);
      }
      if (parsed.data.status !== 'approved') revokeUserSessionsAndDisconnect(target.id);
      store.addAudit({
        siteId: target.primarySiteId,
        actorProfileId: actor.id,
        actorEmail: actor.email,
        actorName: actor.fullName,
        action: `user.status_${parsed.data.status}`,
        targetType: 'profile',
        targetId: target.id,
        details: { previousStatus, newStatus: parsed.data.status },
      });
      store.save();
      broadcastToAuthorized('activity:update', { type: 'personnel_updated', profileId: target.id });
      res.json({ profile: store.stripSensitive(target) });
    })
  );

  app.patch(
    '/api/personnel/:id/role',
    requireAuth,
    requireAdmin,
    asyncRoute(async (req: AuthedRequest, res) => {
      const actor = req.user!;
      const targetId = String(req.params.id);
      const parsed = roleUpdateSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid role or site assignment payload.' });
        return;
      }
      if (targetId === actor.id && parsed.data.roleKey !== actor.roleKey) {
        res.status(403).json({ error: 'You cannot alter your own role.' });
        return;
      }

      if (useSupabase()) {
        const org = await supabaseRepo.getPrimaryOrganization();
        const target = await supabaseRepo.getProfileById(targetId);
        if (!target) {
          res.status(404).json({ error: 'Employee profile not found.' });
          return;
        }
        if (
          actor.roleKey !== 'super_admin' &&
          (parsed.data.roleKey === 'super_admin' || target.roleKey === 'super_admin')
        ) {
          res.status(403).json({ error: 'Only Super Admins can assign Super Admin privileges.' });
          return;
        }
        const updated = await supabaseRepo.updateProfileRole({
          targetId,
          organizationId: org.id,
          roleKey: parsed.data.roleKey,
          primarySiteId: parsed.data.primarySiteId,
          assignedSiteIds: parsed.data.assignedSiteIds,
          actorId: actor.id,
        });
        await supabaseRepo.addAuditLog({
          organizationId: org.id,
          siteId: parsed.data.primarySiteId,
          actorProfileId: actor.id,
          actorEmail: actor.email,
          action: 'user.role_updated',
          targetType: 'profile',
          targetId,
          details: { previousRole: target.roleKey, newRole: parsed.data.roleKey },
        });
        res.json({ profile: updated });
        return;
      }

      const target = store.db.profiles.find((p) => p.id === targetId);
      if (!target) {
        res.status(404).json({ error: 'Employee profile not found.' });
        return;
      }
      if (
        actor.roleKey !== 'super_admin' &&
        (parsed.data.roleKey === 'super_admin' || target.roleKey === 'super_admin')
      ) {
        res.status(403).json({ error: 'Only Super Admins can assign Super Admin privileges.' });
        return;
      }
      const prevRole = target.roleKey;
      target.roleKey = parsed.data.roleKey;
      target.assignedSiteIds = parsed.data.assignedSiteIds;
      target.primarySiteId = parsed.data.primarySiteId;
      target.updatedAt = new Date().toISOString();
      store.addAudit({
        siteId: target.primarySiteId,
        actorProfileId: actor.id,
        actorEmail: actor.email,
        actorName: actor.fullName,
        action: 'user.role_updated',
        targetType: 'profile',
        targetId: target.id,
        details: { previousRole: prevRole, newRole: target.roleKey },
      });
      store.save();
      res.json({ profile: store.stripSensitive(target) });
    })
  );

  // ----- Channels -----
  app.get(
    '/api/channels',
    requireAuth,
    requireApproved,
    asyncRoute(async (req: AuthedRequest, res) => {
      const user = req.user!;
      const includeArchived = req.query.includeArchived === 'true' && isAdminRole(user.roleKey);
      if (useSupabase()) {
        const org = await supabaseRepo.getPrimaryOrganization();
        const channels = await supabaseRepo.listChannelsWithMeta(
          org.id,
          getOnlineUserIds(),
          activeFloors,
          (ch, memberIds) => {
            if (!includeArchived && ch.status === 'archived') return false;
            if (user.roleKey === 'super_admin') return true;
            if (user.roleKey === 'site_admin' && user.assignedSiteIds.includes(ch.siteId)) {
              return true;
            }
            return memberIds.includes(user.id);
          }
        );
        res.json({ channels });
        return;
      }

      const list = store.db.channels
        .filter((c) => {
          if (!includeArchived && c.status === 'archived') return false;
          if (user.roleKey === 'super_admin') return true;
          if (user.roleKey === 'site_admin' && user.assignedSiteIds.includes(c.siteId)) return true;
          return store.db.channelMembers.some(
            (cm) => cm.channelId === c.id && cm.profileId === user.id && cm.canSubscribe
          );
        })
        .map((c) => buildLocalChannelWithMeta(c.id, true))
        .filter((x): x is ChannelWithMeta => x !== null);
      res.json({ channels: list });
    })
  );

  app.post(
    '/api/channels',
    requireAuth,
    requireAdmin,
    asyncRoute(async (req: AuthedRequest, res) => {
      const actor = req.user!;
      const parsed = channelCreateSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid channel configuration.' });
        return;
      }
      if (!canManageSite(actor.roleKey, actor.assignedSiteIds, parsed.data.siteId)) {
        res.status(403).json({ error: 'You cannot create channels for this site.' });
        return;
      }
      const code = sanitizeText(parsed.data.code, 24).toUpperCase();

      if (useSupabase()) {
        const org = await supabaseRepo.getPrimaryOrganization();
        const ch = await supabaseRepo.createChannel({
          organizationId: org.id,
          siteId: parsed.data.siteId,
          name: sanitizeText(parsed.data.name, 80),
          code,
          description: sanitizeText(parsed.data.description, 300),
          channelType: parsed.data.channelType as ChannelType,
          maxTransmissionSeconds: parsed.data.maxTransmissionSeconds,
          rfMappedFrequency: parsed.data.rfMappedFrequency
            ? sanitizeText(parsed.data.rfMappedFrequency, 60)
            : null,
          createdBy: actor.id,
        });
        await supabaseRepo.addAuditLog({
          organizationId: org.id,
          siteId: ch.siteId,
          actorProfileId: actor.id,
          actorEmail: actor.email,
          action: 'channel.created',
          targetType: 'channel',
          targetId: ch.id,
          details: { name: ch.name, code: ch.code },
        });
        broadcastToAuthorized('channel:update', { action: 'created', channelId: ch.id });
        const meta = await supabaseRepo.listChannelsWithMeta(
          org.id,
          getOnlineUserIds(),
          activeFloors,
          (c) => c.id === ch.id
        );
        res.status(201).json({ channel: meta[0] ?? ch });
        return;
      }

      if (store.db.channels.some((c) => c.code.toUpperCase() === code)) {
        res.status(409).json({ error: 'Channel code already exists.' });
        return;
      }
      const now = new Date().toISOString();
      const channelId = crypto.randomUUID();
      const channel = {
        id: channelId,
        organizationId: store.db.organization.id,
        siteId: parsed.data.siteId,
        name: sanitizeText(parsed.data.name, 80),
        code,
        description: sanitizeText(parsed.data.description, 300),
        channelType: parsed.data.channelType as ChannelType,
        status: 'active' as const,
        livekitRoomName: `simone_${code.toLowerCase().replace(/[^a-z0-9]/g, '_')}_${channelId.slice(0, 8)}`,
        maxTransmissionSeconds: parsed.data.maxTransmissionSeconds,
        rfMappedFrequency: parsed.data.rfMappedFrequency ? sanitizeText(parsed.data.rfMappedFrequency, 60) : null,
        createdBy: actor.id,
        createdAt: now,
        updatedAt: now,
      };
      store.db.channels.push(channel);
      store.db.channelMembers.push({
        id: crypto.randomUUID(),
        channelId: channel.id,
        profileId: actor.id,
        canPublish: true,
        canSubscribe: true,
        assignedBy: actor.id,
        createdAt: now,
      });
      store.addAudit({
        siteId: channel.siteId,
        actorProfileId: actor.id,
        actorEmail: actor.email,
        actorName: actor.fullName,
        action: 'channel.created',
        targetType: 'channel',
        targetId: channel.id,
        details: { name: channel.name, code: channel.code },
      });
      store.save();
      broadcastToAuthorized('channel:update', { action: 'created', channelId: channel.id });
      res.status(201).json({ channel: buildLocalChannelWithMeta(channel.id, true) });
    })
  );

  app.patch(
    '/api/channels/:id',
    requireAuth,
    requireAdmin,
    asyncRoute(async (req: AuthedRequest, res) => {
      const actor = req.user!;
      const channelId = String(req.params.id);
      const parsed = channelPatchSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid channel update payload.' });
        return;
      }

      if (useSupabase()) {
        const org = await supabaseRepo.getPrimaryOrganization();
        const channels = await supabaseRepo.listChannelsRaw(org.id);
        const existing = channels.find((c) => c.id === channelId);
        if (!existing) {
          res.status(404).json({ error: 'Channel not found.' });
          return;
        }
        if (!canManageSite(actor.roleKey, actor.assignedSiteIds, existing.siteId)) {
          res.status(403).json({ error: 'You cannot edit this channel.' });
          return;
        }
        const updated = await supabaseRepo.updateChannel(channelId, parsed.data);
        if (updated.status !== 'active' && activeFloors.has(channelId)) {
          await releaseFloorLock(channelId, activeFloors.get(channelId)!.speakerProfileId, 'connection_lost');
        }
        await supabaseRepo.addAuditLog({
          organizationId: org.id,
          siteId: existing.siteId,
          actorProfileId: actor.id,
          actorEmail: actor.email,
          action: updated.status === 'archived' ? 'channel.archived' : 'channel.updated',
          targetType: 'channel',
          targetId: channelId,
          details: { name: updated.name, status: updated.status },
        });
        broadcastToAuthorized('channel:update', { action: 'updated', channelId });
        const meta = await supabaseRepo.listChannelsWithMeta(
          org.id,
          getOnlineUserIds(),
          activeFloors,
          (c) => c.id === channelId
        );
        res.json({ channel: meta[0] ?? updated });
        return;
      }

      const channel = store.db.channels.find((c) => c.id === channelId);
      if (!channel) {
        res.status(404).json({ error: 'Channel not found.' });
        return;
      }
      if (!canManageSite(actor.roleKey, actor.assignedSiteIds, channel.siteId)) {
        res.status(403).json({ error: 'You cannot edit this channel.' });
        return;
      }
      if (parsed.data.name !== undefined) channel.name = sanitizeText(parsed.data.name, 80);
      if (parsed.data.description !== undefined) channel.description = sanitizeText(parsed.data.description, 300);
      if (parsed.data.status !== undefined) channel.status = parsed.data.status;
      if (parsed.data.channelType !== undefined) channel.channelType = parsed.data.channelType;
      if (parsed.data.maxTransmissionSeconds !== undefined) {
        channel.maxTransmissionSeconds = parsed.data.maxTransmissionSeconds;
      }
      channel.updatedAt = new Date().toISOString();
      if (channel.status !== 'active' && activeFloors.has(channel.id)) {
        await releaseFloorLock(channel.id, activeFloors.get(channel.id)!.speakerProfileId, 'connection_lost');
      }
      store.addAudit({
        siteId: channel.siteId,
        actorProfileId: actor.id,
        actorEmail: actor.email,
        actorName: actor.fullName,
        action: channel.status === 'archived' ? 'channel.archived' : 'channel.updated',
        targetType: 'channel',
        targetId: channel.id,
        details: { name: channel.name, status: channel.status },
      });
      store.save();
      broadcastToAuthorized('channel:update', { action: 'updated', channelId: channel.id });
      res.json({ channel: buildLocalChannelWithMeta(channel.id, true) });
    })
  );

  app.post(
    '/api/channels/:id/members',
    requireAuth,
    requireAdmin,
    asyncRoute(async (req: AuthedRequest, res) => {
      const actor = req.user!;
      const channelId = String(req.params.id);
      const parsed = memberAssignSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid member assignment payload.' });
        return;
      }

      if (useSupabase()) {
        const org = await supabaseRepo.getPrimaryOrganization();
        await supabaseRepo.assignChannelMember({
          channelId,
          profileId: parsed.data.profileId,
          canPublish: parsed.data.canPublish,
          canSubscribe: parsed.data.canSubscribe,
          assignedBy: actor.id,
        });
        await supabaseRepo.addAuditLog({
          organizationId: org.id,
          siteId: null,
          actorProfileId: actor.id,
          actorEmail: actor.email,
          action: 'channel.member_assigned',
          targetType: 'channel',
          targetId: channelId,
          details: { memberId: parsed.data.profileId, canPublish: parsed.data.canPublish },
        });
        broadcastToAuthorized('channel:update', { action: 'members_updated', channelId });
        const meta = await supabaseRepo.listChannelsWithMeta(
          org.id,
          getOnlineUserIds(),
          activeFloors,
          (c) => c.id === channelId
        );
        res.json({ channel: meta[0] });
        return;
      }

      const channel = store.db.channels.find((c) => c.id === channelId);
      if (!channel) {
        res.status(404).json({ error: 'Channel not found.' });
        return;
      }
      const existing = store.db.channelMembers.find(
        (m) => m.channelId === channel.id && m.profileId === parsed.data.profileId
      );
      if (existing) {
        existing.canPublish = parsed.data.canPublish;
        existing.canSubscribe = parsed.data.canSubscribe;
      } else {
        store.db.channelMembers.push({
          id: crypto.randomUUID(),
          channelId: channel.id,
          profileId: parsed.data.profileId,
          canPublish: parsed.data.canPublish,
          canSubscribe: parsed.data.canSubscribe,
          assignedBy: actor.id,
          createdAt: new Date().toISOString(),
        });
      }
      store.save();
      broadcastToAuthorized('channel:update', { action: 'members_updated', channelId });
      res.json({ channel: buildLocalChannelWithMeta(channel.id, true) });
    })
  );

  app.delete(
    '/api/channels/:id/members/:profileId',
    requireAuth,
    requireAdmin,
    asyncRoute(async (req: AuthedRequest, res) => {
      const actor = req.user!;
      const channelId = String(req.params.id);
      const profileId = String(req.params.profileId);

      if (useSupabase()) {
        const org = await supabaseRepo.getPrimaryOrganization();
        await supabaseRepo.removeChannelMember(channelId, profileId);
        if (activeFloors.get(channelId)?.speakerProfileId === profileId) {
          await releaseFloorLock(channelId, profileId, 'connection_lost');
        }
        await supabaseRepo.addAuditLog({
          organizationId: org.id,
          siteId: null,
          actorProfileId: actor.id,
          actorEmail: actor.email,
          action: 'channel.member_removed',
          targetType: 'channel',
          targetId: channelId,
          details: { memberId: profileId },
        });
        broadcastToAuthorized('channel:update', { action: 'members_updated', channelId });
        const meta = await supabaseRepo.listChannelsWithMeta(
          org.id,
          getOnlineUserIds(),
          activeFloors,
          (c) => c.id === channelId
        );
        res.json({ channel: meta[0] });
        return;
      }

      store.db.channelMembers = store.db.channelMembers.filter(
        (m) => !(m.channelId === channelId && m.profileId === profileId)
      );
      if (activeFloors.get(channelId)?.speakerProfileId === profileId) {
        await releaseFloorLock(channelId, profileId, 'connection_lost');
      }
      store.save();
      broadcastToAuthorized('channel:update', { action: 'members_updated', channelId });
      res.json({ channel: buildLocalChannelWithMeta(channelId, true) });
    })
  );

  // ----- Devices -----
  app.get(
    '/api/devices',
    requireAuth,
    requireApproved,
    asyncRoute(async (req: AuthedRequest, res) => {
      const user = req.user!;
      if (useSupabase()) {
        const org = await supabaseRepo.getPrimaryOrganization();
        const devices = await supabaseRepo.listDevices(org.id);
        res.json({
          devices:
            user.roleKey === 'super_admin'
              ? devices
              : isAdminRole(user.roleKey)
                ? devices.filter((d) => !d.siteId || user.assignedSiteIds.includes(d.siteId))
                : devices.filter((d) => d.profileId === user.id),
        });
        return;
      }
      const devices =
        user.roleKey === 'super_admin'
          ? store.db.devices
          : isAdminRole(user.roleKey)
            ? store.db.devices.filter((d) => !d.siteId || user.assignedSiteIds.includes(d.siteId))
            : store.db.devices.filter((d) => d.profileId === user.id);
      res.json({ devices });
    })
  );

  app.post(
    '/api/devices',
    requireAuth,
    requireAdmin,
    asyncRoute(async (req: AuthedRequest, res) => {
      const actor = req.user!;
      const parsed = deviceCreateSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Provide device label, platform, and hardware identifier.' });
        return;
      }
      const hwId = sanitizeText(parsed.data.hardwareIdentifier, 100).toUpperCase();
      const siteId = parsed.data.siteId || actor.primarySiteId;

      if (useSupabase()) {
        const org = await supabaseRepo.getPrimaryOrganization();
        const device = await supabaseRepo.createDevice({
          organizationId: org.id,
          profileId: parsed.data.profileId || null,
          siteId,
          label: sanitizeText(parsed.data.label, 100),
          platform: parsed.data.platform,
          hardwareIdentifier: hwId,
          firmwareVersion: parsed.data.firmwareVersion
            ? sanitizeText(parsed.data.firmwareVersion, 40)
            : null,
          registeredBy: actor.id,
        });
        await supabaseRepo.addAuditLog({
          organizationId: org.id,
          siteId,
          actorProfileId: actor.id,
          actorEmail: actor.email,
          action: 'device.registered',
          targetType: 'device',
          targetId: device.id,
          details: { label: device.label, platform: device.platform },
        });
        res.status(201).json({ device });
        return;
      }

      if (store.db.devices.some((d) => d.hardwareIdentifier === hwId)) {
        res.status(409).json({ error: 'Hardware identifier is already registered.' });
        return;
      }
      const device = {
        id: crypto.randomUUID(),
        organizationId: store.db.organization.id,
        profileId: parsed.data.profileId || null,
        siteId,
        label: sanitizeText(parsed.data.label, 100),
        platform: parsed.data.platform,
        hardwareIdentifier: hwId,
        status: 'active' as const,
        firmwareVersion: parsed.data.firmwareVersion ? sanitizeText(parsed.data.firmwareVersion, 40) : null,
        lastActiveAt: null,
        registeredBy: actor.id,
        revokedBy: null,
        revokedAt: null,
        createdAt: new Date().toISOString(),
      };
      store.db.devices.unshift(device);
      store.save();
      res.status(201).json({ device });
    })
  );

  app.patch(
    '/api/devices/:id/revoke',
    requireAuth,
    requireAdmin,
    asyncRoute(async (req: AuthedRequest, res) => {
      const actor = req.user!;
      const deviceId = String(req.params.id);
      if (useSupabase()) {
        const org = await supabaseRepo.getPrimaryOrganization();
        const device = await supabaseRepo.revokeDevice(deviceId, actor.id);
        await supabaseRepo.addAuditLog({
          organizationId: org.id,
          siteId: device.siteId,
          actorProfileId: actor.id,
          actorEmail: actor.email,
          action: 'device.revoked',
          targetType: 'device',
          targetId: device.id,
          details: { label: device.label },
        });
        res.json({ device });
        return;
      }
      const device = store.db.devices.find((d) => d.id === deviceId);
      if (!device) {
        res.status(404).json({ error: 'Device not found.' });
        return;
      }
      device.status = 'revoked';
      device.revokedBy = actor.id;
      device.revokedAt = new Date().toISOString();
      store.save();
      res.json({ device });
    })
  );

  // ----- PTT Floor Control & LiveKit Token -----
  app.get('/api/ptt/state', requireAuth, requireApproved, (_req, res) => {
    res.json({
      floors: Array.from(activeFloors.values()),
      events: store.db.pttEvents.slice(0, 40),
      livekitConfigured: isLiveKitConfigured(),
    });
  });

  app.post(
    '/api/ptt/acquire',
    requireAuth,
    requireApproved,
    pttLimiter,
    asyncRoute(async (req: AuthedRequest, res) => {
      const channelId = typeof req.body?.channelId === 'string' ? req.body.channelId : '';
      const preempt = Boolean(req.body?.preempt);
      if (!channelId) {
        res.status(400).json({ error: 'Channel ID is required.' });
        return;
      }
      const result = await acquireFloorLock(req.user!, channelId, preempt);
      if (!result.ok) {
        res.status(result.code).json({
          error: result.error,
          currentSpeaker: result.currentSpeaker ?? null,
        });
        return;
      }
      res.json({ floor: result.floor });
    })
  );

  app.post(
    '/api/ptt/release',
    requireAuth,
    requireApproved,
    pttLimiter,
    asyncRoute(async (req: AuthedRequest, res) => {
      const channelId = typeof req.body?.channelId === 'string' ? req.body.channelId : '';
      const released = await releaseFloorLock(channelId, req.user!.id, 'floor_released');
      res.json({ released });
    })
  );

  app.post(
    '/api/ptt/token',
    requireAuth,
    requireApproved,
    asyncRoute(async (req: AuthedRequest, res) => {
      const user = req.user!;
      const channelId = typeof req.body?.channelId === 'string' ? req.body.channelId : '';
      if (!channelId || !(await canUserAccessChannel(user, channelId))) {
        res.status(403).json({ error: 'Not authorized to access audio for this channel.' });
        return;
      }
      let roomName = `simone_${channelId}`;
      let siteId = user.primarySiteId;
      if (useSupabase()) {
        const org = await supabaseRepo.getPrimaryOrganization();
        const ch = (await supabaseRepo.listChannelsRaw(org.id)).find((c) => c.id === channelId);
        if (ch) {
          roomName = ch.livekitRoomName;
          siteId = ch.siteId;
        }
      } else {
        const ch = store.db.channels.find((c) => c.id === channelId);
        if (ch) {
          roomName = ch.livekitRoomName;
          siteId = ch.siteId;
        }
      }
      const tokenRes = createLiveKitAudioToken({
        roomName,
        identity: user.id,
        participantName: `${user.fullName} (${user.employeeId})`,
        metadata: { role: user.roleKey, employeeId: user.employeeId, siteId },
        canPublish: await canUserPublishChannel(user, channelId),
        canSubscribe: true,
      });
      res.json(tokenRes);
    })
  );

  // ----- Emergencies -----
  app.get(
    '/api/emergencies',
    requireAuth,
    requireApproved,
    asyncRoute(async (req: AuthedRequest, res) => {
      const user = req.user!;
      if (useSupabase()) {
        const org = await supabaseRepo.getPrimaryOrganization();
        const alerts = await supabaseRepo.listEmergencies(org.id);
        res.json({
          alerts: alerts.filter(
            (e) =>
              user.roleKey === 'super_admin' ||
              user.assignedSiteIds.includes(e.siteId) ||
              e.senderProfileId === user.id
          ),
        });
        return;
      }
      res.json({
        alerts: store.db.emergencyAlerts.filter(
          (e) =>
            user.roleKey === 'super_admin' ||
            user.assignedSiteIds.includes(e.siteId) ||
            e.senderProfileId === user.id
        ),
      });
    })
  );

  app.post(
    '/api/emergencies',
    requireAuth,
    requireApproved,
    emergencyLimiter,
    asyncRoute(async (req: AuthedRequest, res) => {
      const user = req.user!;
      const parsed = emergencyCreateSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Provide an emergency message (at least 3 characters).' });
        return;
      }

      if (useSupabase()) {
        const org = await supabaseRepo.getPrimaryOrganization();
        const alert = await supabaseRepo.createEmergency({
          organizationId: org.id,
          siteId: user.primarySiteId,
          channelId: parsed.data.channelId || null,
          senderProfileId: user.id,
          message: sanitizeText(parsed.data.message, 500),
          locationNote: parsed.data.locationNote ? sanitizeText(parsed.data.locationNote, 200) : null,
        });
        await supabaseRepo.addAuditLog({
          organizationId: org.id,
          siteId: alert.siteId,
          actorProfileId: user.id,
          actorEmail: user.email,
          action: 'emergency.created',
          targetType: 'emergency_alert',
          targetId: alert.id,
          details: { message: alert.message },
        });
        broadcastToAuthorized('emergency:created', { alert });
        res.status(201).json({ alert });
        return;
      }

      const site = store.db.sites.find((s) => s.id === user.primarySiteId);
      const ch = parsed.data.channelId
        ? store.db.channels.find((c) => c.id === parsed.data.channelId) ?? null
        : null;
      const now = new Date().toISOString();
      const alert = {
        id: crypto.randomUUID(),
        organizationId: store.db.organization.id,
        siteId: user.primarySiteId,
        siteName: site?.name ?? 'Unknown Site',
        channelId: ch?.id ?? null,
        channelName: ch?.name ?? null,
        senderProfileId: user.id,
        senderName: user.fullName,
        senderEmployeeId: user.employeeId,
        message: sanitizeText(parsed.data.message, 500),
        locationNote: parsed.data.locationNote ? sanitizeText(parsed.data.locationNote, 200) : null,
        status: 'active' as const,
        acknowledgedBy: null,
        acknowledgedAt: null,
        resolvedBy: null,
        resolvedAt: null,
        resolutionNote: null,
        createdAt: now,
        updatedAt: now,
      };
      store.db.emergencyAlerts.unshift(alert);
      store.save();
      broadcastToAuthorized('emergency:created', { alert });
      res.status(201).json({ alert });
    })
  );

  app.patch(
    '/api/emergencies/:id/resolve',
    requireAuth,
    requireApproved,
    requireSupervisorOrAbove,
    asyncRoute(async (req: AuthedRequest, res) => {
      const actor = req.user!;
      const alertId = String(req.params.id);
      const parsed = emergencyUpdateSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid status update.' });
        return;
      }

      if (useSupabase()) {
        const org = await supabaseRepo.getPrimaryOrganization();
        const alert = await supabaseRepo.updateEmergencyStatus({
          organizationId: org.id,
          alertId,
          status: parsed.data.status,
          actorId: actor.id,
          resolutionNote: parsed.data.resolutionNote
            ? sanitizeText(parsed.data.resolutionNote, 300)
            : undefined,
        });
        await supabaseRepo.addAuditLog({
          organizationId: org.id,
          siteId: alert.siteId,
          actorProfileId: actor.id,
          actorEmail: actor.email,
          action: `emergency.${parsed.data.status}`,
          targetType: 'emergency_alert',
          targetId: alert.id,
          details: { status: parsed.data.status },
        });
        broadcastToAuthorized('emergency:updated', { alert });
        res.json({ alert });
        return;
      }

      const alert = store.db.emergencyAlerts.find((e) => e.id === alertId);
      if (!alert) {
        res.status(404).json({ error: 'Emergency alert not found.' });
        return;
      }
      const now = new Date().toISOString();
      alert.status = parsed.data.status;
      alert.updatedAt = now;
      if (parsed.data.status === 'acknowledged') {
        alert.acknowledgedBy = actor.fullName;
        alert.acknowledgedAt = now;
      } else {
        alert.resolvedBy = actor.fullName;
        alert.resolvedAt = now;
        alert.resolutionNote = parsed.data.resolutionNote || 'Resolved by site command.';
      }
      store.save();
      broadcastToAuthorized('emergency:updated', { alert });
      res.json({ alert });
    })
  );

  // ----- RF Gateways -----
  app.get(
    '/api/gateways',
    requireAuth,
    requireApproved,
    asyncRoute(async (req: AuthedRequest, res) => {
      const user = req.user!;
      if (useSupabase()) {
        const org = await supabaseRepo.getPrimaryOrganization();
        const gws = await supabaseRepo.listGateways(org.id);
        res.json({
          gateways: gws.filter(
            (g) => user.roleKey === 'super_admin' || user.assignedSiteIds.includes(g.siteId)
          ),
        });
        return;
      }
      const gateways = store.db.radioGateways
        .filter((g) => user.roleKey === 'super_admin' || user.assignedSiteIds.includes(g.siteId))
        .map((g) => {
          const adapter = createRfAdapter(g.protocol);
          return {
            ...g,
            siteName: store.db.sites.find((s) => s.id === g.siteId)?.name ?? 'Unknown Site',
            mappedChannelName: g.mappedChannelId
              ? store.db.channels.find((c) => c.id === g.mappedChannelId)?.name ?? null
              : null,
            hardwareIntegrated: adapter.hardwareIntegrated,
            status: adapter.getStatus(),
            capabilities: adapter.getCapabilities(),
          };
        });
      res.json({ gateways });
    })
  );

  app.post(
    '/api/gateways',
    requireAuth,
    requireAdmin,
    asyncRoute(async (req: AuthedRequest, res) => {
      const actor = req.user!;
      if (actor.roleKey !== 'super_admin') {
        res.status(403).json({ error: 'Only Super Admins can register RF gateways.' });
        return;
      }
      const parsed = gatewayCreateSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid RF gateway specification.' });
        return;
      }
      if (useSupabase()) {
        const org = await supabaseRepo.getPrimaryOrganization();
        const gateway = await supabaseRepo.createGateway({
          organizationId: org.id,
          siteId: parsed.data.siteId,
          name: sanitizeText(parsed.data.name, 100),
          protocol: parsed.data.protocol as GatewayProtocol,
          vendorModel: parsed.data.vendorModel ? sanitizeText(parsed.data.vendorModel, 120) : null,
          endpointUri: parsed.data.endpointUri ? sanitizeText(parsed.data.endpointUri, 240) : null,
          mappedChannelId: parsed.data.mappedChannelId || null,
          rfFrequencyLabel: parsed.data.rfFrequencyLabel
            ? sanitizeText(parsed.data.rfFrequencyLabel, 80)
            : null,
        });
        res.status(201).json({ gateway });
        return;
      }
      const adapter = createRfAdapter(parsed.data.protocol as GatewayProtocol);
      const gateway = {
        id: crypto.randomUUID(),
        organizationId: store.db.organization.id,
        siteId: parsed.data.siteId,
        name: sanitizeText(parsed.data.name, 100),
        protocol: parsed.data.protocol as GatewayProtocol,
        vendorModel: parsed.data.vendorModel ? sanitizeText(parsed.data.vendorModel, 120) : null,
        endpointUri: parsed.data.endpointUri ? sanitizeText(parsed.data.endpointUri, 240) : null,
        mappedChannelId: parsed.data.mappedChannelId || null,
        rfFrequencyLabel: parsed.data.rfFrequencyLabel
          ? sanitizeText(parsed.data.rfFrequencyLabel, 80)
          : null,
        hardwareIntegrated: adapter.hardwareIntegrated,
        status: adapter.getStatus(),
        capabilities: adapter.getCapabilities(),
        note: sanitizeText(parsed.data.note, 300),
        lastHeartbeatAt: null,
        createdAt: new Date().toISOString(),
      };
      store.db.radioGateways.push(gateway);
      store.save();
      res.status(201).json({ gateway });
    })
  );

  // ----- Audit Logs -----
  app.get(
    '/api/audit-logs',
    requireAuth,
    requireAdmin,
    asyncRoute(async (req: AuthedRequest, res) => {
      const user = req.user!;
      if (useSupabase()) {
        const org = await supabaseRepo.getPrimaryOrganization();
        const logs = await supabaseRepo.listAuditLogs(org.id, 200);
        res.json({
          logs:
            user.roleKey === 'super_admin'
              ? logs
              : logs.filter((l) => l.siteId && user.assignedSiteIds.includes(l.siteId)),
        });
        return;
      }
      const logs =
        user.roleKey === 'super_admin'
          ? store.db.auditLogs
          : store.db.auditLogs.filter((l) => l.siteId && user.assignedSiteIds.includes(l.siteId));
      res.json({ logs: logs.slice(0, 200) });
    })
  );

  // ---------------------------------------------------------------------------
  // HTTP Server + WebSocket Server (Same Port 3000)
  // ---------------------------------------------------------------------------
  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws' });

  wss.on('connection', (ws) => {
    let authedProfile: Profile | null = null;
    const authTimeout = setTimeout(() => {
      if (!authedProfile) {
        try {
          ws.close(4001, 'Authentication timeout');
        } catch {
          // ignore
        }
      }
    }, 8_000);

    ws.on('message', async (rawData) => {
      try {
        const msg = JSON.parse(rawData.toString()) as {
          type?: string;
          payload?: Record<string, unknown>;
        };
        if (!msg || typeof msg.type !== 'string') return;

        if (msg.type === 'auth') {
          const token = typeof msg.payload?.token === 'string' ? msg.payload.token : '';
          const found = token ? await resolveProfileFromToken(token) : null;
          if (!found || !isApprovedStatus(found.profile.status)) {
            ws.send(
              JSON.stringify({
                type: 'auth:error',
                payload: {
                  error: found
                    ? 'Account is pending or restricted. Radio access denied.'
                    : 'Invalid or expired session token.',
                },
              })
            );
            ws.close(4003, 'Unauthorized');
            return;
          }
          authedProfile = found.profile;
          clearTimeout(authTimeout);
          wsClients.set(ws, {
            profileId: found.profile.id,
            roleKey: found.profile.roleKey,
            siteIds: found.profile.assignedSiteIds,
            activeChannelId: null,
            connectedAt: new Date().toISOString(),
          });
          ws.send(
            JSON.stringify({
              type: 'auth:ok',
              payload: {
                onlineUserIds: Array.from(getOnlineUserIds()),
                activeFloors: Array.from(activeFloors.values()),
              },
            })
          );
          broadcastPresence();
          return;
        }

        if (!authedProfile) return;

        if (msg.type === 'channel:select') {
          const chId = typeof msg.payload?.channelId === 'string' ? msg.payload.channelId : null;
          const client = wsClients.get(ws);
          if (client && chId && (await canUserAccessChannel(authedProfile, chId))) {
            client.activeChannelId = chId;
          }
          return;
        }

        if (msg.type === 'ptt:acquire') {
          const chId = typeof msg.payload?.channelId === 'string' ? msg.payload.channelId : '';
          const preempt = Boolean(msg.payload?.preempt);
          const result = await acquireFloorLock(authedProfile, chId, preempt);
          if (!result.ok) {
            ws.send(
              JSON.stringify({
                type: 'ptt:denied',
                payload: {
                  channelId: chId,
                  error: result.error,
                  currentSpeaker: result.currentSpeaker ?? null,
                },
              })
            );
          }
          return;
        }

        if (msg.type === 'ptt:release') {
          const chId = typeof msg.payload?.channelId === 'string' ? msg.payload.channelId : '';
          await releaseFloorLock(chId, authedProfile.id, 'floor_released');
          return;
        }

        if (msg.type === 'ping') {
          ws.send(JSON.stringify({ type: 'pong', payload: { ts: Date.now() } }));
        }
      } catch {
        // ignore malformed payloads
      }
    });

    ws.on('close', () => {
      clearTimeout(authTimeout);
      const client = wsClients.get(ws);
      wsClients.delete(ws);
      if (client) {
        for (const [channelId, lock] of activeFloors.entries()) {
          if (lock.speakerProfileId === client.profileId) {
            const stillConnected = Array.from(wsClients.values()).some(
              (c) => c.profileId === client.profileId
            );
            if (!stillConnected) {
              void releaseFloorLock(channelId, client.profileId, 'connection_lost');
            }
          }
        }
        broadcastPresence();
      }
    });
  });

  // ---------------------------------------------------------------------------
  // Vite Middleware (Dev) or Static Dist (Prod)
  // ---------------------------------------------------------------------------
  const isProd = process.env.NODE_ENV === 'production';
  const distDir = path.resolve(process.cwd(), 'dist');

  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else if (fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const port = Number(process.env.PORT || 3000);
  server.listen(port, '0.0.0.0', () => {
    console.log(
      `SIMONE 2WAY RADIO server listening on http://localhost:${port} (store: ${
        useSupabase() ? 'supabase_external' : 'server_local_persistent'
      })`
    );
  });
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});

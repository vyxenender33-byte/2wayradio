# SIMONE 2WAY RADIO

**One Team. One Channel. Instant Communication.**

A security-first, responsive full-stack Push-to-Talk (PTT) communication platform built for construction companies managing 100+ personnel across multiple sites.

---

## Architecture Overview

| Layer | Implementation | Notes |
| --- | --- | --- |
| **Web Frontend** | React 19, TypeScript, Tailwind CSS v4, Vite | Responsive admin portal + mobile-first worker PTT radio interface |
| **Backend Runtime** | Node.js, Express, `ws` WebSocket Server (`server.ts`) | Server-authoritative RBAC, PTT floor control, rate limiting, audit logging |
| **Persistence (Active Runtime)** | Server-side transactional JSON store (`./data/simone-store.json`) | Uses `crypto.scrypt` password hashing with per-user salts; no plaintext credentials |
| **Supabase PostgreSQL Migrations** | `/supabase/migrations/001_initial_schema.sql`, `002_rls_policies.sql`, `003_seed_reference_roles.sql` | Ready for all 13 tables with UUID PKs, foreign keys, enums, indexes, and strict RLS policies |
| **Online Voice Media (LiveKit)** | `/server/livekit.ts` | Server-side HS256 JWT token minting for audio-only rooms; reports `Setup Required` until LiveKit env vars are set |
| **Offline RF Radio Gateways** | `/server/rfAdapter.ts`, `/src/lib/rfAdapter.ts` | Adapter-based hardware interface layer (DMR, P25, TETRA, LoRa Mesh, Analog RoIP). No simulated RF |

---

## Implemented Features

- **Authentication & First-Run Setup**: Atomic one-time Super Admin claim screen on first boot, email/password sign-in, and personnel self-registration that strictly assigns `status: pending` and `role: worker`.
- **Server-Side RBAC & Account Gating**: `super_admin`, `site_admin`, `supervisor`, and `worker` roles validated server-side on every REST endpoint and WebSocket action. Pending, suspended, revoked, and deactivated accounts cannot join channels, transmit, or receive PTT events.
- **Session Security**: In-memory `Authorization: Bearer` tokens (never written to `localStorage` or `sessionStorage`), SHA-256 hashed server-side session lookup, instant token revocation on logout/suspension, and sliding-window rate limiting on auth, PTT, and emergency routes.
- **Admin Command Portal**: Real-time KPI summary, personnel search/filter/approve/reject/suspend/reactivate/deactivate, role & site assignment, device registration/revocation, channel creation/editing/archiving/membership management, emergency alert resolution, and site-scoped audit log viewer.
- **Worker Radio Interface**: Mobile-first touch PTT transceiver (also expands to full desktop workspace) with press-and-hold PTT (pointer + Spacebar), genuine Web Audio API microphone permission & input meter, real-time floor lock status, busy-channel rejection, participant presence list, emergency alert trigger, and bottom tab navigation.
- **Real-Time WebSocket Coordination**: Server-authoritative per-channel floor locking (prevents simultaneous transmitters), 45s lease expiration, automatic release on disconnect, live presence, channel updates, and instant emergency broadcasts with exponential-backoff reconnection.
- **Supabase Migration Pack**: Production-ready SQL migrations covering all 13 requested entities (`organizations`, `sites`, `roles`, `profiles`, `memberships`, `channels`, `channel_members`, `devices`, `ptt_sessions`, `ptt_events`, `emergency_alerts`, `audit_logs`, `radio_gateways`) plus strict RLS and privilege-escalation trigger guards.

---

## Pending External Integrations

1. **External Supabase Project**: Run the three SQL migrations in `/supabase/migrations/` in your Supabase SQL Editor and set `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY`.
2. **LiveKit WebRTC SFU Audio**: Provision a LiveKit Cloud or self-hosted SFU server, install `livekit-client` on clients, and configure `LIVEKIT_URL`, `LIVEKIT_API_KEY`, and `LIVEKIT_API_SECRET`. Until configured, the app runs real server-authoritative PTT floor control and displays an honest **LiveKit Setup Required** state rather than faking voice audio.
3. **Physical Offline RF Radio Hardware**: Ordinary smartphones **cannot** communicate 2–3 km off-grid via RF without dedicated hardware. Integrating real offline RF requires physical DMR/P25/TETRA/LoRa handsets, repeater infrastructure, and an IP-bridged RoIP gateway speaking the `RfGatewayAdapter` contract in `/server/rfAdapter.ts`.
4. **Native Mobile Clients**: Kotlin (Android) and Swift (iOS) apps can connect directly to the same REST `/api/*` and WebSocket `/ws` endpoints plus the Supabase/LiveKit contracts documented here.

---

## Environment Variables

Copy `.env.example` to `.env` (never commit real secrets):

```bash
APP_URL="http://localhost:3000"
SESSION_SECRET=""
ADMIN_BOOTSTRAP_SECRET=""
VITE_SUPABASE_URL=""
VITE_SUPABASE_ANON_KEY=""
SUPABASE_SERVICE_ROLE_KEY=""
LIVEKIT_URL=""
LIVEKIT_API_KEY=""
LIVEKIT_API_SECRET=""
RF_GATEWAY_ENDPOINT=""
RF_GATEWAY_API_KEY=""
```

---

## Local Development

```bash
npm install
npm run dev
```

Visit `http://localhost:3000`. On first launch, complete the inline **First-Run Super Admin Setup** form to create your organization's primary administrator account.

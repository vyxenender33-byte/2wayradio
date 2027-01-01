// Frontend adapter types for Online (LiveKit/IP) vs Offline RF Radio Gateway mode.
// Standard smartphone hardware cannot transmit 2–3 km off-grid RF without dedicated hardware.

import type { GatewayProtocol, RadioMode } from '../shared/types';

export interface RadioModeDescriptor {
  id: RadioMode;
  label: string;
  shortLabel: string;
  availableNow: boolean;
  requiresHardware: boolean;
  description: string;
}

export const RADIO_MODES: RadioModeDescriptor[] = [
  {
    id: 'online',
    label: 'Online IP Radio (WebRTC + Floor Control)',
    shortLabel: 'Online IP',
    availableNow: true,
    requiresHardware: false,
    description:
      'Internet-backed push-to-talk coordination with server-authoritative floor control and LiveKit audio-only room tokens.',
  },
  {
    id: 'offline_rf_gateway',
    label: 'Offline RF Radio Gateway (Hardware Adapter)',
    shortLabel: 'Offline RF',
    availableNow: false,
    requiresHardware: true,
    description:
      'Hardware-dependent adapter interface for external DMR, P25, TETRA, LoRa Mesh, or Analog RoIP gateways. Not active until physical RF equipment is integrated.',
  },
];

export const PROTOCOL_LABELS: Record<GatewayProtocol, string> = {
  dmr_tier2: 'DMR Tier II',
  dmr_tier3: 'DMR Tier III',
  p25: 'Project 25 (P25)',
  tetra: 'TETRA',
  lora_mesh: 'LoRa Mesh',
  analog_roip: 'Analog RoIP',
};

// Adapter-based integration contract for future physical RF radio gateways.
// Supports DMR Tier II/III, P25, TETRA, LoRa Mesh, and Analog RoIP bridges.
// IMPORTANT: Offline RF is hardware-dependent. Standard smartphones cannot
// communicate 2-3 km off-grid via RF without compatible external hardware.

import type { GatewayProtocol, GatewayStatus } from '../src/shared/types.ts';

export interface RfPttEventPayload {
  gatewayId: string;
  mappedChannelId: string;
  radioUnitId: string;
  event: 'tx_start' | 'tx_stop' | 'emergency_key' | 'battery_low' | 'heartbeat';
  signalRssiDbm?: number;
  timestamp: string;
}

export interface RfGatewayCapabilities {
  ptt: boolean;
  audioBridge: boolean;
  telemetry: boolean;
}

export interface RfGatewayAdapter {
  readonly protocol: GatewayProtocol;
  readonly hardwareIntegrated: boolean;
  getStatus(): GatewayStatus;
  getCapabilities(): RfGatewayCapabilities;
  sendPttKey(
    gatewayId: string,
    channelId: string,
    action: 'key_down' | 'key_up'
  ): Promise<{ accepted: boolean; reason: string }>;
  parseInboundEvent(raw: unknown): RfPttEventPayload | null;
}

// Default unconfigured adapter — never simulates fake RF communication.
export class UnconfiguredRfGatewayAdapter implements RfGatewayAdapter {
  readonly protocol: GatewayProtocol;
  readonly hardwareIntegrated = false;

  constructor(protocol: GatewayProtocol) {
    this.protocol = protocol;
  }

  getStatus(): GatewayStatus {
    return 'unconfigured';
  }

  getCapabilities(): RfGatewayCapabilities {
    return { ptt: false, audioBridge: false, telemetry: false };
  }

  async sendPttKey(
    _gatewayId: string,
    _channelId: string,
    _action: 'key_down' | 'key_up'
  ): Promise<{ accepted: boolean; reason: string }> {
    return {
      accepted: false,
      reason:
        'Offline RF hardware gateway is not integrated. Connect compatible physical DMR/P25/TETRA/RoIP equipment and configure RF_GATEWAY_ENDPOINT before keying RF channels.',
    };
  }

  parseInboundEvent(_raw: unknown): RfPttEventPayload | null {
    return null;
  }
}

export function createRfAdapter(protocol: GatewayProtocol): RfGatewayAdapter {
  return new UnconfiguredRfGatewayAdapter(protocol);
}

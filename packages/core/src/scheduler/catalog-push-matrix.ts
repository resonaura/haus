/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { UNIFIED_INTEGRATION_CATALOG } from '../integrations/catalog.js';
import type { LocalDependency, LogicalIntegrationSpec } from '../integrations/schema.js';
import type { TransportLane } from './types.js';

export type SyncMechanism =
  | 'matter_subscription'
  | 'hap_event'
  | 'mqtt_events'
  | 'miot_mqtt'
  | 'rpc_ws_notify'
  | 'coiot_udp'
  | 'websocket_push'
  | 'native_api_subscribe'
  | 'udp_push'
  | 'zigbee_reporting'
  | 'thread_event'
  | 'ble_adv_notify'
  | 'sse_eventstream'
  | 'adaptive_poll';

export interface IntegrationSyncProfile {
  readonly integrationId: string;
  readonly localDependency: LocalDependency;
  readonly preferredMechanism: SyncMechanism;
  readonly fallbackMechanism: SyncMechanism;
  readonly lane: TransportLane;
  readonly hasUpstreamPush: boolean;
  readonly hausPushSupported: boolean;
  readonly reconcileIntervalMs: number;
  readonly adaptivePollActiveMs: number;
  readonly adaptivePollIdleMs: number;
  readonly suspendOnWanDown: boolean;
  readonly notes: string;
}

const PUSH_OVERRIDES: Readonly<
  Record<string, Omit<IntegrationSyncProfile, 'integrationId' | 'localDependency'>>
> = {
  matter: {
    preferredMechanism: 'matter_subscription',
    fallbackMechanism: 'adaptive_poll',
    lane: 'matter',
    hasUpstreamPush: true,
    hausPushSupported: true,
    reconcileIntervalMs: 120_000,
    adaptivePollActiveMs: 5_000,
    adaptivePollIdleMs: 45_000,
    suspendOnWanDown: false,
    notes: 'Attribute subscriptions + Liveness timeout fallback',
  },
  homekit: {
    preferredMechanism: 'hap_event',
    fallbackMechanism: 'adaptive_poll',
    lane: 'hap',
    hasUpstreamPush: true,
    hausPushSupported: true,
    reconcileIntervalMs: 120_000,
    adaptivePollActiveMs: 3_000,
    adaptivePollIdleMs: 30_000,
    suspendOnWanDown: false,
    notes: 'HAP IP EVENT/1.0 subscriptions over persistent TLS/TCP session',
  },
  tuya: {
    preferredMechanism: 'mqtt_events',
    fallbackMechanism: 'adaptive_poll',
    lane: 'cloud',
    hasUpstreamPush: true,
    hausPushSupported: true,
    reconcileIntervalMs: 180_000,
    adaptivePollActiveMs: 15_000,
    adaptivePollIdleMs: 60_000,
    suspendOnWanDown: false,
    notes: 'MQTT status push when WAN up; local Tuya LAN lane remains independent',
  },
  xiaomi: {
    preferredMechanism: 'miot_mqtt',
    fallbackMechanism: 'adaptive_poll',
    lane: 'cloud',
    hasUpstreamPush: true,
    hausPushSupported: true,
    reconcileIntervalMs: 180_000,
    adaptivePollActiveMs: 12_000,
    adaptivePollIdleMs: 60_000,
    suspendOnWanDown: false,
    notes: 'MIoT MQTT push + LAN MIoT fallback without re-auth on transient outages',
  },
  shelly: {
    preferredMechanism: 'rpc_ws_notify',
    fallbackMechanism: 'coiot_udp',
    lane: 'lan',
    hasUpstreamPush: true,
    hausPushSupported: true,
    reconcileIntervalMs: 90_000,
    adaptivePollActiveMs: 5_000,
    adaptivePollIdleMs: 45_000,
    suspendOnWanDown: false,
    notes: 'Gen2+ WebSocket NotifyStatus/NotifyFullStatus + Gen1 CoIoT multicast',
  },
  wled: {
    preferredMechanism: 'websocket_push',
    fallbackMechanism: 'adaptive_poll',
    lane: 'lan',
    hasUpstreamPush: true,
    hausPushSupported: true,
    reconcileIntervalMs: 90_000,
    adaptivePollActiveMs: 3_000,
    adaptivePollIdleMs: 45_000,
    suspendOnWanDown: false,
    notes: 'WLED native /ws JSON state push',
  },
  mqtt: {
    preferredMechanism: 'mqtt_events',
    fallbackMechanism: 'mqtt_events',
    lane: 'mqtt',
    hasUpstreamPush: true,
    hausPushSupported: true,
    reconcileIntervalMs: 300_000,
    adaptivePollActiveMs: 10_000,
    adaptivePollIdleMs: 60_000,
    suspendOnWanDown: false,
    notes: 'Broker wildcard topic subscriptions + LWT availability',
  },
  esphome: {
    preferredMechanism: 'native_api_subscribe',
    fallbackMechanism: 'adaptive_poll',
    lane: 'lan',
    hasUpstreamPush: true,
    hausPushSupported: true,
    reconcileIntervalMs: 120_000,
    adaptivePollActiveMs: 5_000,
    adaptivePollIdleMs: 45_000,
    suspendOnWanDown: false,
    notes: 'ESPHome Native API protobuf SubscribeStatesRequest',
  },
  wiz: {
    preferredMechanism: 'udp_push',
    fallbackMechanism: 'adaptive_poll',
    lane: 'lan',
    hasUpstreamPush: true,
    hausPushSupported: true,
    reconcileIntervalMs: 90_000,
    adaptivePollActiveMs: 5_000,
    adaptivePollIdleMs: 45_000,
    suspendOnWanDown: false,
    notes: 'WiZ UDP syncPilot push notifications (models supporting registration)',
  },
  govee: {
    preferredMechanism: 'udp_push',
    fallbackMechanism: 'adaptive_poll',
    lane: 'lan',
    hasUpstreamPush: true,
    hausPushSupported: true,
    reconcileIntervalMs: 90_000,
    adaptivePollActiveMs: 8_000,
    adaptivePollIdleMs: 45_000,
    suspendOnWanDown: false,
    notes: 'Unified Govee core: LAN UDP devStatus + BLE adv + cloud fallback',
  },
  hue: {
    preferredMechanism: 'sse_eventstream',
    fallbackMechanism: 'adaptive_poll',
    lane: 'lan',
    hasUpstreamPush: true,
    hausPushSupported: true,
    reconcileIntervalMs: 120_000,
    adaptivePollActiveMs: 5_000,
    adaptivePollIdleMs: 30_000,
    suspendOnWanDown: false,
    notes: 'Philips Hue CLIP v2 /eventstream/clip/v2 SSE notifications',
  },
  lutron_caseta: {
    preferredMechanism: 'rpc_ws_notify',
    fallbackMechanism: 'adaptive_poll',
    lane: 'lan',
    hasUpstreamPush: true,
    hausPushSupported: true,
    reconcileIntervalMs: 120_000,
    adaptivePollActiveMs: 5_000,
    adaptivePollIdleMs: 45_000,
    suspendOnWanDown: false,
    notes: 'LEAP TLS persistent subscription notifications',
  },
  switchbot: {
    preferredMechanism: 'ble_adv_notify',
    fallbackMechanism: 'adaptive_poll',
    lane: 'ble_hosted',
    hasUpstreamPush: true,
    hausPushSupported: true,
    reconcileIntervalMs: 120_000,
    adaptivePollActiveMs: 10_000,
    adaptivePollIdleMs: 60_000,
    suspendOnWanDown: false,
    notes: 'BLE advertisements on Mini/Air/Hub; cloud webhook/poll fallback when no BLE',
  },
  sonoff: {
    preferredMechanism: 'sse_eventstream',
    fallbackMechanism: 'adaptive_poll',
    lane: 'lan',
    hasUpstreamPush: true,
    hausPushSupported: false,
    reconcileIntervalMs: 90_000,
    adaptivePollActiveMs: 6_000,
    adaptivePollIdleMs: 45_000,
    suspendOnWanDown: false,
    notes: 'Sonoff DIY / eWeLink LAN mDNS TXT push & WebSocket cloud upstream',
  },
  tplink: {
    preferredMechanism: 'adaptive_poll',
    fallbackMechanism: 'adaptive_poll',
    lane: 'lan',
    hasUpstreamPush: false,
    hausPushSupported: false,
    reconcileIntervalMs: 60_000,
    adaptivePollActiveMs: 5_000,
    adaptivePollIdleMs: 30_000,
    suspendOnWanDown: false,
    notes: 'Kasa/Tapo LAN TCP/KLAP requires adaptive polling (200ms post-cmd confirm)',
  },
  lifx: {
    preferredMechanism: 'adaptive_poll',
    fallbackMechanism: 'adaptive_poll',
    lane: 'lan',
    hasUpstreamPush: false,
    hausPushSupported: false,
    reconcileIntervalMs: 60_000,
    adaptivePollActiveMs: 6_000,
    adaptivePollIdleMs: 35_000,
    suspendOnWanDown: false,
    notes: 'LIFX LAN UDP request/ack protocol',
  },
  yeelight: {
    preferredMechanism: 'rpc_ws_notify',
    fallbackMechanism: 'adaptive_poll',
    lane: 'lan',
    hasUpstreamPush: true,
    hausPushSupported: true,
    reconcileIntervalMs: 90_000,
    adaptivePollActiveMs: 6_000,
    adaptivePollIdleMs: 45_000,
    suspendOnWanDown: false,
    notes: 'Yeelight persistent LAN TCP line JSON props push notifications',
  },
  broadlink: {
    preferredMechanism: 'adaptive_poll',
    fallbackMechanism: 'adaptive_poll',
    lane: 'lan',
    hasUpstreamPush: false,
    hausPushSupported: false,
    reconcileIntervalMs: 60_000,
    adaptivePollActiveMs: 10_000,
    adaptivePollIdleMs: 60_000,
    suspendOnWanDown: false,
    notes: 'Broadlink LAN UDP encrypted request/response',
  },
};

function deriveProfileFromSpec(spec: LogicalIntegrationSpec): IntegrationSyncProfile {
  const override = PUSH_OVERRIDES[spec.id];
  if (override) {
    return {
      integrationId: spec.id,
      localDependency: spec.localDependency,
      ...override,
    };
  }

  const allTransports = new Set(spec.providers.flatMap((p) => p.transports));
  const hasMqtt = allTransports.has('mqtt') || allTransports.has('mqtts');
  const hasWs = allTransports.has('lan_ws');
  const hasLan =
    allTransports.has('lan_http') ||
    allTransports.has('lan_https') ||
    allTransports.has('lan_udp') ||
    allTransports.has('lan_tcp');
  const cloudOnly = spec.localDependency === 'cloud_required' && !hasLan && !hasMqtt;

  if (hasMqtt) {
    return {
      integrationId: spec.id,
      localDependency: spec.localDependency,
      preferredMechanism: 'mqtt_events',
      fallbackMechanism: 'adaptive_poll',
      lane: cloudOnly ? 'cloud' : 'mqtt',
      hasUpstreamPush: true,
      hausPushSupported: true,
      reconcileIntervalMs: 180_000,
      adaptivePollActiveMs: 10_000,
      adaptivePollIdleMs: 60_000,
      suspendOnWanDown: cloudOnly,
      notes: 'Derived from MQTT upstream transport',
    };
  }
  if (hasWs) {
    return {
      integrationId: spec.id,
      localDependency: spec.localDependency,
      preferredMechanism: 'websocket_push',
      fallbackMechanism: 'adaptive_poll',
      lane: hasLan ? 'lan' : 'cloud',
      hasUpstreamPush: true,
      hausPushSupported: false,
      reconcileIntervalMs: 120_000,
      adaptivePollActiveMs: 8_000,
      adaptivePollIdleMs: 45_000,
      suspendOnWanDown: cloudOnly,
      notes: 'Derived from WebSocket upstream transport',
    };
  }

  return {
    integrationId: spec.id,
    localDependency: spec.localDependency,
    preferredMechanism: 'adaptive_poll',
    fallbackMechanism: 'adaptive_poll',
    lane: hasLan ? 'lan' : 'cloud',
    hasUpstreamPush: false,
    hausPushSupported: false,
    reconcileIntervalMs: cloudOnly ? 180_000 : 90_000,
    adaptivePollActiveMs: cloudOnly ? 20_000 : 10_000,
    adaptivePollIdleMs: cloudOnly ? 120_000 : 60_000,
    suspendOnWanDown: cloudOnly,
    notes: cloudOnly
      ? 'Cloud API adaptive polling suspended during WAN outage'
      : 'LAN adaptive polling',
  };
}

export const INTEGRATION_SYNC_MATRIX: readonly IntegrationSyncProfile[] =
  UNIFIED_INTEGRATION_CATALOG.map(deriveProfileFromSpec);

const MATRIX_BY_ID = new Map<string, IntegrationSyncProfile>(
  INTEGRATION_SYNC_MATRIX.map((entry) => [entry.integrationId, entry]),
);

export function getIntegrationSyncProfile(
  integrationId: string,
): IntegrationSyncProfile | undefined {
  const fromCatalog = MATRIX_BY_ID.get(integrationId);
  if (fromCatalog) return fromCatalog;
  const override = PUSH_OVERRIDES[integrationId];
  return override
    ? {
        integrationId,
        localDependency: 'local_preferred',
        ...override,
      }
    : undefined;
}

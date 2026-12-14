/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { CapabilityId, CapabilityRuntimeReport } from '@haus/core/capabilities';
import { HUB_AUTH_SERVICE } from '../auth/tokens.js';
import { BACKUPS_SERVICE } from '../backup/backups.controller.js';
import { CAMERA_SERVICE } from '../camera/tokens.js';
import { CLUSTER_SERVICE } from '../cluster/cluster.controller.js';
import { CommissioningService } from '../commissioning/service.js';
import { LanDiscoveryService } from '../commissioning/lan/scanner.js';
import { HubNetworkDeviceService } from '../commissioning/network/service.js';
import { EVENTS_SERVICE } from '../events/tokens.js';
import { CustomAddonRepositoryService } from '../home/apps/repositories.js';
import { STANDALONE_HOME_SERVICE } from '../home/home.service.js';
import {
  HAUS_HOMEKIT_CONTROLLER_SERVICE,
  HAUS_HOMEKIT_PUBLICATION_SERVICE,
} from '../homekit/tokens.js';
import { KITSUNE_SERVICE } from '../kitsune/kitsune.controller.js';
import { LIVE_SERVICE } from '../live/tokens.js';
import { HAUS_MATTER_SERVICE } from '../matter/tokens.js';
import { HubBluetoothService } from '../media/bluetooth.service.js';
import { HubMediaService } from '../media/media.service.js';
import { NativeUplinkService } from '../media/uplink/service.js';
import { HAUS_MQTT_SERVICE } from '../mqtt/tokens.js';
import { PREFERENCES_SERVICE } from '../preferences/preferences.controller.js';
import { SERVERS_SERVICE } from '../servers/servers.controller.js';
import { HubTerminalService } from '../servers/terminal/service.js';
import { STATS_SERVICE } from '../stats/tokens.js';
import { STREAM_SERVICE } from '../stream/tokens.js';

export type ProbeToken = string | symbol | (abstract new (...args: never[]) => unknown);

export interface ProbeContext {
  /** Whether a provider is mounted in this composition. */
  has(token: ProbeToken): boolean;
  get<T>(token: ProbeToken): T | undefined;
}

type Probe = (context: ProbeContext) => CapabilityRuntimeReport | undefined;

const available: CapabilityRuntimeReport = { state: 'available' };

/** Available when every listed provider is mounted; otherwise not built into this Hub. */
const mounted =
  (...tokens: ProbeToken[]): Probe =>
  (context) =>
    tokens.every((token) => context.has(token)) ? available : undefined;

interface MatterLike {
  readonly isConfigured: boolean;
  readonly isRunning: boolean;
}

const matterController: Probe = (context) => {
  const matter = context.get<MatterLike>(HAUS_MATTER_SERVICE);
  if (!matter) return undefined;
  if (!matter.isConfigured) return { state: 'unconfigured', reason: 'matter-server-url' };
  return matter.isRunning ? available : { state: 'unavailable', reason: 'matter-server-offline' };
};

const home = mounted(STANDALONE_HOME_SERVICE);

/**
 * What the full Hub runs, derived from the providers actually mounted and their configuration.
 * A capability absent here is reported `not-compiled`; radios come from hardware detection.
 * Physical IR presses are handled by a connected client today (packages/client remotes hook),
 * so IR receive is reported as client-assisted rather than autonomous.
 */
export const HUB_CAPABILITY_PROBES: Partial<Record<CapabilityId, Probe>> = {
  'hub.core': () => available,
  'hub.storage': home,
  'hub.history': home,
  'hub.statistics': mounted(STATS_SERVICE),
  'hub.backup': mounted(BACKUPS_SERVICE),
  'hub.cluster': mounted(CLUSTER_SERVICE),
  'hub.cluster.coordinator': mounted(CLUSTER_SERVICE),
  'hub.live': mounted(LIVE_SERVICE),
  'hub.preferences': mounted(PREFERENCES_SERVICE),
  'home.rooms': home,
  'home.scenes': home,
  'home.scripts': home,
  'home.adaptiveLighting': home,
  'home.import': home,
  'automation.execute': home,
  'automation.schedule': home,
  'device.discovery': mounted(LanDiscoveryService),
  'device.commissioning': mounted(CommissioningService),
  'protocol.matter.controller': matterController,
  'protocol.homekit.ip': mounted(HAUS_HOMEKIT_CONTROLLER_SERVICE),
  'protocol.homekit.ble': mounted(HAUS_HOMEKIT_CONTROLLER_SERVICE),
  'protocol.homekit.bridge': mounted(HAUS_HOMEKIT_PUBLICATION_SERVICE),
  'protocol.mqtt.client': mounted(HAUS_MQTT_SERVICE),
  'protocol.mqtt.broker': mounted(HAUS_MQTT_SERVICE),
  'integration.native': mounted(HubNetworkDeviceService),
  'integration.kitsune.full': mounted(KITSUNE_SERVICE),
  'integration.apps': mounted(CustomAddonRepositoryService),
  'radio.wifi': () => available,
  'radio.bluetooth': () => available,
  'radio.zigbee': () => available,
  'radio.thread': () => available,
  'remote.ir.transmit': home,
  'remote.ir.receive': (context) =>
    context.has(STANDALONE_HOME_SERVICE)
      ? {
          state: 'client-assisted',
          provider: { kind: 'client', id: 'connected-clients' },
          reason: 'client-dispatch',
        }
      : undefined,
  'media.playback.control': home,
  'media.audio.stream': mounted(HubMediaService),
  'media.audio.route': mounted(HubMediaService),
  'media.audio.calibration': mounted(HubMediaService),
  'media.multiroom': mounted(HubMediaService),
  'media.intercom': mounted(HubMediaService),
  'media.airplay.sender': mounted(HubMediaService),
  'media.airplay.receiver': mounted(HubMediaService),
  'media.chromecast.sender': mounted(HubMediaService),
  'media.chromecast.receiver': mounted(HubMediaService),
  'media.bluetoothAudio': mounted(HubBluetoothService),
  'media.systemAudioCapture': mounted(NativeUplinkService),
  'camera.discovery': mounted(CAMERA_SERVICE),
  'camera.live': mounted(CAMERA_SERVICE, STREAM_SERVICE),
  'camera.recording': mounted(EVENTS_SERVICE),
  'camera.nvr': mounted(EVENTS_SERVICE),
  'camera.ai': mounted(EVENTS_SERVICE),
  'camera.talkback': mounted(CAMERA_SERVICE),
  'camera.homekit': mounted(CAMERA_SERVICE, HAUS_HOMEKIT_PUBLICATION_SERVICE),
  'system.diagnostics': () => available,
  'system.terminal': mounted(HubTerminalService),
  'system.telemetry': mounted(SERVERS_SERVICE),
  'system.repairs': mounted(CommissioningService),
  'system.updates': mounted(CommissioningService),
  'security.clientPairing': mounted(HUB_AUTH_SERVICE),
};

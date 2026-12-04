/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  normalizeBluetoothAddress,
  type BluetoothAdapterDescriptor,
  type BluetoothAudioDevice,
  type BluetoothAudioRole,
  type BluetoothCodecId,
  type CalibrationBluetoothProfile,
  type LatencyObservation,
} from '@haus/core/media';

const execFileAsync = promisify(execFile);

export type BluetoothCommandRunner = (
  file: string,
  args: readonly string[],
) => Promise<{ readonly stdout: string; readonly stderr: string }>;

function defaultRunner(file: string, args: readonly string[]) {
  return execFileAsync(file, [...args], { timeout: 8000 });
}

export interface BluezMediaTransportSnapshot {
  readonly objectPath: string;
  readonly deviceAddress: string;
  readonly uuid: string;
  readonly codecByte: number;
  readonly vendorId?: number;
  readonly vendorCodecId?: number;
  readonly state: 'idle' | 'pending' | 'active';
  /** Raw BlueZ `MediaTransport1.Delay` uint16 in 1/10 millisecond units (null when absent). */
  readonly rawDelayTenthMs: number | null;
  readonly volume?: number;
  readonly sampleRate?: number;
  readonly channels?: number;
}

const UUID_A2DP_SINK = '0000110b';
const UUID_A2DP_SOURCE = '0000110a';
const UUID_HFP = '0000111e';
const UUID_HSP = '00001108';
const UUID_BAP_SINK = '00002bc9';
const UUID_BAP_SOURCE = '00002bcb';

/**
 * Decodes BlueZ A2DP / BAP codec identifiers from `Codec` byte + optional vendor codec IDs.
 */
export function decodeBluezCodec(
  uuid: string,
  codecByte: number,
  vendorId?: number,
  vendorCodecId?: number,
): BluetoothCodecId {
  const lower = uuid.toLowerCase();
  if (lower.startsWith(UUID_BAP_SINK) || lower.startsWith(UUID_BAP_SOURCE)) return 'lc3';
  if (lower.startsWith(UUID_HFP) || lower.startsWith(UUID_HSP)) {
    return codecByte === 2 ? 'msbc' : 'cvsd';
  }
  if (codecByte === 0x00) return 'sbc';
  if (codecByte === 0x02) return 'aac';
  if (codecByte === 0xff) {
    // Sony LDAC: vendor 0x012d, codec 0x00aa
    if (vendorId === 0x012d && vendorCodecId === 0x00aa) return 'ldac';
    // Qualcomm / CSR aptX family: vendor 0x004f / 0x00d7 / 0x000a
    if (vendorId === 0x004f || vendorId === 0x00d7 || vendorId === 0x000a) {
      if (vendorCodecId === 0x0001) return 'aptx';
      if (vendorCodecId === 0x0024) return 'aptx-hd';
      if (vendorCodecId === 0x0002) return 'aptx-ll';
      if (vendorCodecId === 0x00ad) return 'aptx-adaptive';
    }
  }
  return 'unknown';
}

export function profileFromBluezUuid(uuid: string): CalibrationBluetoothProfile {
  const lower = uuid.toLowerCase();
  if (lower.startsWith(UUID_BAP_SINK) || lower.startsWith(UUID_BAP_SOURCE)) return 'le-audio';
  if (lower.startsWith(UUID_HFP)) return 'hfp';
  if (lower.startsWith(UUID_HSP)) return 'hsp';
  if (lower.startsWith(UUID_A2DP_SINK) || lower.startsWith(UUID_A2DP_SOURCE)) return 'a2dp';
  return 'none';
}

/**
 * Converts BlueZ `MediaTransport1.Delay` (uint16 in 1/10 millisecond units per BlueZ D-Bus API)
 * to milliseconds. Returns `null` when absent or invalid — NEVER fabricates a hardcoded default.
 */
export function bluezTenthMsDelayToMs(rawDelayTenthMs: number | null | undefined): number | null {
  if (rawDelayTenthMs === null || rawDelayTenthMs === undefined) return null;
  if (!Number.isFinite(rawDelayTenthMs) || rawDelayTenthMs <= 0) return null;
  return Number((rawDelayTenthMs * 0.1).toFixed(2));
}

/**
 * Extracts `BluezMediaTransportSnapshot` objects from `busctl --json=short call org.bluez / org.freedesktop.DBus.ObjectManager GetManagedObjects`.
 */
export function parseBluezManagedObjects(
  rawJson: string,
  hubId: string,
  nowMs = Date.now(),
): {
  readonly adapters: readonly BluetoothAdapterDescriptor[];
  readonly devices: readonly BluetoothAudioDevice[];
  readonly transports: readonly BluezMediaTransportSnapshot[];
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return { adapters: [], devices: [], transports: [] };
  }

  // `busctl --json=short` wraps output as `{ type: "a{oa{sa{sv}}}", data: [ { "/org/bluez/...": ... } ] }`
  const rootObj =
    parsed &&
    typeof parsed === 'object' &&
    Array.isArray((parsed as { data?: unknown[] }).data) &&
    typeof (parsed as { data: unknown[] }).data[0] === 'object'
      ? ((parsed as { data: Record<string, unknown>[] }).data[0] ?? {})
      : (parsed as Record<string, unknown>);

  const unwrap = (val: unknown): unknown => {
    if (val && typeof val === 'object' && 'data' in (val as Record<string, unknown>)) {
      return (val as Record<string, unknown>).data;
    }
    return val;
  };

  const adapters: BluetoothAdapterDescriptor[] = [];
  const transportsByAddr = new Map<string, BluezMediaTransportSnapshot>();
  const transports: BluezMediaTransportSnapshot[] = [];

  for (const [path, ifacesRaw] of Object.entries(rootObj)) {
    if (!ifacesRaw || typeof ifacesRaw !== 'object') continue;
    const ifaces = ifacesRaw as Record<string, Record<string, unknown>>;

    const adapter = ifaces['org.bluez.Adapter1'];
    if (adapter) {
      const adapterId = path.split('/').pop() ?? 'hci0';
      const uuids = Array.isArray(unwrap(adapter.UUIDs))
        ? (unwrap(adapter.UUIDs) as unknown[]).map((u) => String(u).toLowerCase())
        : [];
      adapters.push({
        adapterId,
        hubId,
        address: normalizeBluetoothAddress(String(unwrap(adapter.Address) ?? '')),
        alias: String(unwrap(adapter.Alias) ?? unwrap(adapter.Name) ?? adapterId),
        powered: Boolean(unwrap(adapter.Powered)),
        discovering: Boolean(unwrap(adapter.Discovering)),
        discoverable: Boolean(unwrap(adapter.Discoverable)),
        discoverableTimeoutSec: Number(unwrap(adapter.DiscoverableTimeout) ?? 180),
        supportsA2dpSource: uuids.length === 0 || uuids.some((u) => u.startsWith(UUID_A2DP_SOURCE)),
        supportsA2dpSink: uuids.some((u) => u.startsWith(UUID_A2DP_SINK)),
        supportsLeAudio: uuids.some(
          (u) => u.startsWith(UUID_BAP_SINK) || u.startsWith(UUID_BAP_SOURCE),
        ),
        activeStreamCount: 0,
        maxConcurrentStreams: 2,
      });
    }

    const transport = ifaces['org.bluez.MediaTransport1'];
    if (transport) {
      const devPath = String(unwrap(transport.Device) ?? '');
      const addrMatch =
        /dev_([0-9A-Fa-f_]{17})/.exec(devPath) ?? /dev_([0-9A-Fa-f_]{17})/.exec(path);
      const addr = addrMatch ? normalizeBluetoothAddress(addrMatch[1]!.replaceAll('_', ':')) : '';
      const uuid = String(unwrap(transport.UUID) ?? '');
      const codecByte = Number(unwrap(transport.Codec) ?? 0xff);
      const rawDelay = unwrap(transport.Delay);
      const rawDelayTenthMs =
        typeof rawDelay === 'number' && Number.isFinite(rawDelay) && rawDelay > 0 ? rawDelay : null;
      const rawState = String(unwrap(transport.State) ?? 'idle');
      const state: BluezMediaTransportSnapshot['state'] =
        rawState === 'active' ? 'active' : rawState === 'pending' ? 'pending' : 'idle';
      const snap: BluezMediaTransportSnapshot = {
        objectPath: path,
        deviceAddress: addr,
        uuid,
        codecByte,
        state,
        rawDelayTenthMs,
        volume:
          typeof unwrap(transport.Volume) === 'number'
            ? Number(unwrap(transport.Volume))
            : undefined,
      };
      transports.push(snap);
      if (addr && (state === 'active' || !transportsByAddr.has(addr))) {
        transportsByAddr.set(addr, snap);
      }
    }
  }

  const devices: BluetoothAudioDevice[] = [];
  for (const [path, ifacesRaw] of Object.entries(rootObj)) {
    if (!ifacesRaw || typeof ifacesRaw !== 'object') continue;
    const ifaces = ifacesRaw as Record<string, Record<string, unknown>>;
    const dev = ifaces['org.bluez.Device1'];
    if (!dev) continue;

    const uuids = Array.isArray(unwrap(dev.UUIDs))
      ? (unwrap(dev.UUIDs) as unknown[]).map((u) => String(u).toLowerCase())
      : [];
    const roles: BluetoothAudioRole[] = [];
    if (uuids.some((u) => u.startsWith(UUID_A2DP_SINK))) roles.push('a2dp-sink');
    if (uuids.some((u) => u.startsWith(UUID_A2DP_SOURCE))) roles.push('a2dp-source');
    if (uuids.some((u) => u.startsWith(UUID_HFP))) roles.push('hfp');
    if (uuids.some((u) => u.startsWith(UUID_HSP))) roles.push('hsp');
    if (uuids.some((u) => u.startsWith(UUID_BAP_SINK) || u.startsWith(UUID_BAP_SOURCE))) {
      roles.push('le-audio-bap');
    }

    // Filter out non-audio BLE sensors/peripherals unless they expose audio profiles
    const icon = String(unwrap(dev.Icon) ?? '').toLowerCase();
    const looksAudio =
      roles.length > 0 ||
      icon.includes('audio') ||
      icon.includes('headset') ||
      icon.includes('headphone');
    if (!looksAudio) continue;

    const address = normalizeBluetoothAddress(String(unwrap(dev.Address) ?? ''));
    const adapterPath = String(unwrap(dev.Adapter) ?? path);
    const adapterMatch = /\/(hci\d+)/.exec(adapterPath);
    const adapterId = adapterMatch?.[1] ?? 'hci0';
    const transport = transportsByAddr.get(address);
    const connected = Boolean(unwrap(dev.Connected));
    const battery = ifaces['org.bluez.Battery1'];
    const batteryPct =
      battery && typeof unwrap(battery.Percentage) === 'number'
        ? Number(unwrap(battery.Percentage))
        : undefined;

    const activeProfile: CalibrationBluetoothProfile = transport
      ? profileFromBluezUuid(transport.uuid)
      : roles.includes('le-audio-bap')
        ? 'le-audio'
        : roles.includes('a2dp-sink') || roles.includes('a2dp-source')
          ? 'a2dp'
          : roles.includes('hfp')
            ? 'hfp'
            : 'none';

    const negotiatedCodec: BluetoothCodecId = transport
      ? decodeBluezCodec(
          transport.uuid,
          transport.codecByte,
          transport.vendorId,
          transport.vendorCodecId,
        )
      : 'unknown';

    devices.push({
      id: `bt:${hubId}:${address.replaceAll(':', '').toLowerCase()}`,
      address,
      name: String(unwrap(dev.Name) ?? unwrap(dev.Alias) ?? address),
      alias: unwrap(dev.Alias) ? String(unwrap(dev.Alias)) : undefined,
      hubId,
      adapterId,
      paired: Boolean(unwrap(dev.Paired)),
      trusted: Boolean(unwrap(dev.Trusted)),
      connected,
      blocked: Boolean(unwrap(dev.Blocked)),
      rssi: typeof unwrap(dev.RSSI) === 'number' ? Number(unwrap(dev.RSSI)) : undefined,
      batteryPct,
      activeProfile,
      supportedRoles: roles,
      negotiatedCodec,
      sampleRate: transport?.sampleRate ?? (activeProfile === 'hfp' ? 16000 : 48000),
      channels: activeProfile === 'hfp' || activeProfile === 'hsp' ? 1 : 2,
      reportedDelayMs: bluezTenthMsDelayToMs(transport?.rawDelayTenthMs),
      audioSinkName: `bluez_output.${address.replaceAll(':', '_')}.1`,
      audioSourceName: `bluez_input.${address.replaceAll(':', '_')}.1`,
      state: transport?.state === 'active' ? 'streaming' : connected ? 'connected' : 'disconnected',
      lastSeenAt: nowMs,
    });
  }

  return { adapters, devices, transports };
}

/**
 * Builds truthful `LatencyObservation` records for a Bluetooth audio endpoint.
 * Never fabricates hardcoded latency when `reportedDelayMs` is null.
 */
export function buildBluetoothLatencyObservations(
  device: BluetoothAudioDevice,
  endpointId: string,
  nowMs = Date.now(),
): readonly LatencyObservation[] {
  if (device.reportedDelayMs === null) {
    return [
      {
        id: `bt:${endpointId}:transport`,
        endpointId,
        component: 'bluetooth-transport',
        valueMs: null,
        uncertaintyMs: Number.POSITIVE_INFINITY,
        source: 'bluez-media-transport',
        provenance: 'unknown',
        clockDomain: 'uncontrolled',
        observedAtMs: nowMs,
        validityMs: 15_000,
        sampleRate: device.sampleRate,
        format: `${device.activeProfile}:${device.negotiatedCodec}`,
        transport: 'bluetooth',
      },
    ];
  }

  return [
    {
      id: `bt:${endpointId}:transport`,
      endpointId,
      component: 'bluetooth-transport',
      valueMs: device.reportedDelayMs,
      uncertaintyMs: device.activeProfile === 'le-audio' ? 6.0 : 18.0,
      source: 'bluez-media-transport',
      provenance: 'reported',
      clockDomain: 'protocol-buffered',
      observedAtMs: nowMs,
      validityMs: 15_000,
      sampleRate: device.sampleRate,
      format: `${device.activeProfile}:${device.negotiatedCodec}`,
      transport: 'bluetooth',
    },
  ];
}

/**
 * Linux BlueZ D-Bus adapter for discovering, pairing, trusting, connecting, disconnecting,
 * and configuring A2DP/HFP/LE-Audio endpoints on a Linux Hub.
 * Never auto-pairs or auto-connects without explicit user intent.
 */
export class BluezDbusAdapter {
  constructor(
    private readonly hubId: string,
    private readonly run: BluetoothCommandRunner = defaultRunner,
  ) {}

  async inspectManagedObjects(nowMs = Date.now()): Promise<{
    readonly adapters: readonly BluetoothAdapterDescriptor[];
    readonly devices: readonly BluetoothAudioDevice[];
    readonly transports: readonly BluezMediaTransportSnapshot[];
  }> {
    const res = await this.run('busctl', [
      '--json=short',
      'call',
      'org.bluez',
      '/',
      'org.freedesktop.DBus.ObjectManager',
      'GetManagedObjects',
    ]).catch(() => ({ stdout: '', stderr: '' }));
    if (!res.stdout.trim()) return { adapters: [], devices: [], transports: [] };
    return parseBluezManagedObjects(res.stdout, this.hubId, nowMs);
  }

  async setDiscovery(adapterId: string, enabled: boolean): Promise<boolean> {
    const path = `/org/bluez/${adapterId}`;
    const method = enabled ? 'StartDiscovery' : 'StopDiscovery';
    try {
      await this.run('busctl', ['call', 'org.bluez', path, 'org.bluez.Adapter1', method]);
      return true;
    } catch {
      return false;
    }
  }

  async setDiscoverable(adapterId: string, enabled: boolean, timeoutSec = 60): Promise<boolean> {
    const safeTimeout = Math.max(10, Math.min(120, Math.round(timeoutSec)));
    const path = `/org/bluez/${adapterId}`;
    try {
      await this.run('busctl', [
        'set-property',
        'org.bluez',
        path,
        'org.bluez.Adapter1',
        'DiscoverableTimeout',
        'u',
        String(safeTimeout),
      ]);
      await this.run('busctl', [
        'set-property',
        'org.bluez',
        path,
        'org.bluez.Adapter1',
        'Discoverable',
        'b',
        enabled ? 'true' : 'false',
      ]);
      return true;
    } catch {
      return false;
    }
  }

  private deviceObjectPath(adapterId: string, address: string): string {
    return `/org/bluez/${adapterId}/dev_${normalizeBluetoothAddress(address).replaceAll(':', '_')}`;
  }

  async pair(adapterId: string, address: string): Promise<boolean> {
    try {
      await this.run('busctl', [
        'call',
        'org.bluez',
        this.deviceObjectPath(adapterId, address),
        'org.bluez.Device1',
        'Pair',
      ]);
      return true;
    } catch {
      return false;
    }
  }

  async trust(adapterId: string, address: string, trusted: boolean): Promise<boolean> {
    try {
      await this.run('busctl', [
        'set-property',
        'org.bluez',
        this.deviceObjectPath(adapterId, address),
        'org.bluez.Device1',
        'Trusted',
        'b',
        trusted ? 'true' : 'false',
      ]);
      return true;
    } catch {
      return false;
    }
  }

  async connect(adapterId: string, address: string): Promise<boolean> {
    try {
      await this.run('busctl', [
        'call',
        'org.bluez',
        this.deviceObjectPath(adapterId, address),
        'org.bluez.Device1',
        'Connect',
      ]);
      return true;
    } catch {
      return false;
    }
  }

  async disconnect(adapterId: string, address: string): Promise<boolean> {
    try {
      await this.run('busctl', [
        'call',
        'org.bluez',
        this.deviceObjectPath(adapterId, address),
        'org.bluez.Device1',
        'Disconnect',
      ]);
      return true;
    } catch {
      return false;
    }
  }

  async remove(adapterId: string, address: string): Promise<boolean> {
    try {
      await this.run('busctl', [
        'call',
        'org.bluez',
        `/org/bluez/${adapterId}`,
        'org.bluez.Adapter1',
        'RemoveDevice',
        'o',
        this.deviceObjectPath(adapterId, address),
      ]);
      return true;
    } catch {
      return false;
    }
  }
}

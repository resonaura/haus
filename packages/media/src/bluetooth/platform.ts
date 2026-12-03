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
  type BluetoothAudioDevice,
  type BluetoothAudioRole,
  type BluetoothPlatformCapabilityRow,
} from '@haus/core/media';
import type { BluetoothCommandRunner } from './bluez.js';

const execFileAsync = promisify(execFile);

function defaultRunner(file: string, args: readonly string[]) {
  return execFileAsync(file, [...args], { timeout: 8000 });
}

/**
 * Authoritative, honest Bluetooth audio support matrix per OS.
 * Explicitly separates native OS-controlled pairing vs Linux BlueZ D-Bus full control,
 * and never conflates BLE GATT with Bluetooth Classic A2DP audio.
 */
export function getBluetoothPlatformSupportMatrix(): readonly BluetoothPlatformCapabilityRow[] {
  return [
    {
      platform: 'linux',
      a2dpSource: 'native',
      a2dpSink: 'native',
      hfpHsp: 'native',
      leAudioBap: 'metadata-and-os',
      inAppPairing: 'full-dbus',
      transportDelayReporting: 'bluez-media-transport-0.1ms',
      notes:
        'Haus runtime integrates BlueZ D-Bus (Adapter1/Device1/MediaTransport1) + PipeWire/PulseAudio A2DP source and LinuxBluetoothSinkCapture A2DP sink PCM data plane; Delay reported in 0.1 ms units where supported by sink.',
    },
    {
      platform: 'darwin',
      a2dpSource: 'os-managed',
      a2dpSink: 'unsupported',
      hfpHsp: 'os-managed',
      leAudioBap: 'unsupported',
      inAppPairing: 'os-settings-only',
      transportDelayReporting: 'os-audio-api-only',
      notes:
        'OS capability: macOS CoreAudio routes to paired Bluetooth endpoints; Haus runtime enumerates paired endpoints (system_profiler) and routes via CoreAudio device selector. Pairing stays in macOS System Settings; macOS exposes no public A2DP sink API.',
    },
    {
      platform: 'win32',
      a2dpSource: 'os-managed',
      a2dpSink: 'unsupported',
      hfpHsp: 'os-managed',
      leAudioBap: 'metadata-and-os',
      inAppPairing: 'os-mediated',
      transportDelayReporting: 'os-audio-api-only',
      notes:
        'OS capability: Windows WASAPI routes paired Bluetooth A2DP/HFP/LE-Audio endpoints (legacy XP/Vista/7 uses WinMM). Windows 10/11 OS supports AudioPlaybackConnection sink, but Haus runtime does NOT yet implement Windows A2DP sink capture.',
    },
    {
      platform: 'android',
      a2dpSource: 'os-managed',
      a2dpSink: 'unsupported',
      hfpHsp: 'os-managed',
      leAudioBap: 'metadata-and-os',
      inAppPairing: 'os-mediated',
      transportDelayReporting: 'limited',
      notes:
        'OS capability: Android AudioManager/AudioDeviceInfo exposes active A2DP, SCO/HFP, and API 31+ LE Audio routes; Haus runtime reads route type and timing only (no public A2DP sink role on standard Android).',
    },
    {
      platform: 'ios',
      a2dpSource: 'os-managed',
      a2dpSink: 'unsupported',
      hfpHsp: 'os-managed',
      leAudioBap: 'os-managed',
      inAppPairing: 'os-settings-only',
      transportDelayReporting: 'os-audio-api-only',
      notes:
        'OS capability: iOS restricts Bluetooth Classic pairing to Settings.app and exposes no public A2DP sink API; Haus runtime reads AVAudioSession route type and outputLatency.',
    },
  ];
}

/**
 * Parses macOS `system_profiler SPBluetoothDataType -json` output to enumerate paired/connected
 * Bluetooth audio endpoints honestly (never triggers pairing or connections).
 */
export function parseMacOsSystemProfilerBluetooth(
  rawJson: string,
  hubId: string,
  nowMs = Date.now(),
): readonly BluetoothAudioDevice[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return [];
  }
  const list = (parsed as { SPBluetoothDataType?: unknown[] })?.SPBluetoothDataType;
  if (!Array.isArray(list)) return [];

  const devices: BluetoothAudioDevice[] = [];
  const ingestBucket = (bucket: unknown, connected: boolean) => {
    if (!Array.isArray(bucket)) return;
    for (const entry of bucket) {
      if (!entry || typeof entry !== 'object') continue;
      for (const [name, detailsRaw] of Object.entries(entry as Record<string, unknown>)) {
        if (!detailsRaw || typeof detailsRaw !== 'object') continue;
        const d = detailsRaw as Record<string, unknown>;
        const minor = String(d.device_minorType ?? '').toLowerCase();
        const services = String(d.device_services ?? '').toLowerCase();
        const isAudio =
          minor.includes('headphone') ||
          minor.includes('headset') ||
          minor.includes('speaker') ||
          minor.includes('audio') ||
          services.includes('a2dp') ||
          services.includes('audio');
        if (!isAudio) continue;

        const address = normalizeBluetoothAddress(String(d.device_address ?? name));
        const roles: BluetoothAudioRole[] = ['a2dp-sink'];
        if (services.includes('handsfree') || minor.includes('headset')) roles.push('hfp');
        const batteryRaw = String(d.device_batteryLevelMain ?? '').replace('%', '');
        const batteryPct = batteryRaw ? Number(batteryRaw) : undefined;

        devices.push({
          id: `bt:${hubId}:${address.replaceAll(':', '').toLowerCase()}`,
          address,
          name,
          hubId,
          adapterId: 'macos-bt0',
          paired: true,
          trusted: true,
          connected,
          blocked: false,
          batteryPct: Number.isFinite(batteryPct) ? batteryPct : undefined,
          activeProfile: connected ? 'a2dp' : 'none',
          supportedRoles: roles,
          negotiatedCodec: 'unknown',
          sampleRate: 48000,
          channels: 2,
          reportedDelayMs: null,
          state: connected ? 'connected' : 'disconnected',
          lastSeenAt: nowMs,
        });
      }
    }
  };

  for (const section of list) {
    if (!section || typeof section !== 'object') continue;
    const s = section as Record<string, unknown>;
    ingestBucket(s.device_connected, true);
    ingestBucket(s.device_not_connected, false);
  }
  return devices;
}

export async function probeMacOsBluetoothAudioDevices(
  hubId: string,
  run: BluetoothCommandRunner = defaultRunner,
  nowMs = Date.now(),
): Promise<readonly BluetoothAudioDevice[]> {
  if (process.platform !== 'darwin') return [];
  const res = await run('system_profiler', ['SPBluetoothDataType', '-json']).catch(() => ({
    stdout: '',
    stderr: '',
  }));
  if (!res.stdout.trim()) return [];
  return parseMacOsSystemProfilerBluetooth(res.stdout, hubId, nowMs);
}

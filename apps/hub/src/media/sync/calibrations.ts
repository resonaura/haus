/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import {
  validateCalibrationProfileForContext,
  type CalibrationAudioBackend,
  type CalibrationBluetoothProfile,
  type ClockDomainKind,
  type EndpointCalibrationRecord,
  type ExtendedCalibrationProfile,
  type MediaProtocolId,
  type PhysicalMediaDevice,
} from '@haus/core/media';

export function isLosslessProtocol(protocol: MediaProtocolId): boolean {
  return (
    protocol === 'physical' ||
    protocol === 'haus-native' ||
    protocol === 'airplay2' ||
    protocol === 'airplay1' ||
    protocol === 'dlna'
  );
}

export function clockDomainForProtocol(protocol: MediaProtocolId): ClockDomainKind {
  if (protocol === 'airplay2') return 'ptp';
  if (protocol === 'haus-native' || protocol === 'physical') return 'haus-monotonic';
  if (protocol === 'cast' || protocol === 'fcast' || protocol === 'airplay1')
    return 'protocol-buffered';
  return 'uncontrolled';
}

export function defaultAudioBackendForProtocol(protocol: MediaProtocolId): CalibrationAudioBackend {
  if (protocol === 'physical' || protocol === 'bluetooth') {
    if (process.platform === 'darwin') return 'coreaudio';
    if (process.platform === 'win32') return 'wasapi';
    if (process.platform === 'linux') return 'pipewire';
  }
  return 'network-protocol';
}

/**
 * Builds the `endpointCalibrationsMs` map passed into `compileGroupToMediaGraph` so slower
 * speakers are NEVER delayed more (fixing the legacy sign bug where measured latency was added
 * onto `member.delayOffsetMs` instead of informing `baseLatencyMs`).
 */
export function buildCalibratedEndpointLatenciesMap(input: {
  readonly targets: readonly PhysicalMediaDevice[];
  readonly calibrations?: Readonly<Record<string, EndpointCalibrationRecord>>;
  readonly extendedCalibrations?: Readonly<Record<string, ExtendedCalibrationProfile>>;
  readonly hubId: string;
}): ReadonlyMap<string, number> {
  const out = new Map<string, number>();
  const legacyList = Object.values(input.calibrations ?? {});
  const extList = Object.values(input.extendedCalibrations ?? {});

  for (const device of input.targets) {
    for (const ep of device.endpoints) {
      const key = `${device.id}::${ep.endpointId}`;
      const backend = defaultAudioBackendForProtocol(ep.protocol);
      const btProfile: CalibrationBluetoothProfile = ep.protocol === 'bluetooth' ? 'a2dp' : 'none';

      const extMatch = extList.find(
        (p) =>
          validateCalibrationProfileForContext(p, {
            physicalDeviceId: device.id,
            endpointId: ep.endpointId,
            protocol: ep.protocol,
            hubId: input.hubId,
            audioBackend: backend,
            bluetoothProfile: btProfile,
            codec: p.codec,
            sampleRate: 48_000,
            channelLayout: p.channelLayout,
            listeningPositionId: p.listeningPositionId,
          }).valid,
      );
      if (extMatch) {
        out.set(key, extMatch.measuredTotalLatencyMs);
        continue;
      }

      const legacyMatch = legacyList.find(
        (c) =>
          c.physicalDeviceId === device.id &&
          (c.endpointId === ep.endpointId || c.protocol === ep.protocol),
      );
      if (legacyMatch && legacyMatch.measuredLatencyMs > 0) {
        out.set(key, legacyMatch.measuredLatencyMs + (legacyMatch.acousticDelayMs || 0));
      }
    }
  }
  return out;
}

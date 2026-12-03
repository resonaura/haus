/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import type { NativeDriverPcmDiagnostics } from '@haus/core/media';

export function readDriverPcmDiagnostics(
  value: Readonly<Record<string, unknown>>,
): NativeDriverPcmDiagnostics | undefined {
  if (
    value.backend !== 'driver-ipc' ||
    value.reason !== 'shm_capture' ||
    value.sampleFormat !== 'float32le' ||
    !Number.isInteger(value.sampleRate) ||
    !Number.isInteger(value.channels) ||
    typeof value.sampleRate !== 'number' ||
    typeof value.channels !== 'number'
  )
    return undefined;
  const count = (key: string): number | null => {
    const v = value[key];
    return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null;
  };
  return {
    source: 'virtual-output',
    backend: 'driver-ipc',
    driverUid: typeof value.driverUid === 'string' ? value.driverUid : null,
    selectedDriverUid: typeof value.selectedDriverUid === 'string' ? value.selectedDriverUid : null,
    driverVersion: typeof value.driverVersion === 'string' ? value.driverVersion : null,
    ipcAbiVersion: count('ipcAbiVersion'),
    sampleRate: value.sampleRate,
    channels: value.channels,
    sampleFormat: 'float32le',
    ringOccupancyFrames: count('ringOccupancyFrames'),
    maxRingOccupancyFrames: count('maxRingOccupancyFrames'),
    readFrame: count('readFrame'),
    writeFrame: count('writeFrame'),
    epoch: count('epoch'),
    staleFrames: count('staleFrames'),
    overruns: count('overruns'),
    underruns: count('underruns'),
    lastHostTime: count('lastHostTime'),
    producerRunning: typeof value.producerRunning === 'boolean' ? value.producerRunning : null,
    consumerConnected:
      typeof value.consumerConnected === 'boolean' ? value.consumerConnected : null,
  };
}

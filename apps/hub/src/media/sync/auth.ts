/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type {
  ClockSyncSample,
  MediaActorContext,
  PhysicalMediaDevice,
} from '@haus/core/media';

const MAC_ADDRESS_RE = /^(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i;

/**
 * Resolves the actual OS audio endpoint selector for a Bluetooth speaker.
 * Never returns a raw Bluetooth MAC address and never silently falls back to the system default.
 */
export function resolveBluetoothAudioDeviceSelector(
  device: PhysicalMediaDevice,
): string | undefined {
  const ep =
    device.endpoints.find((e) => e.protocol === 'bluetooth' && e.reachable) ??
    device.endpoints.find((e) => e.protocol === 'bluetooth');
  const candidates = [
    ep?.audioSinkSelector,
    ep?.metadata?.audioSinkName,
    ep?.metadata?.deviceSelector,
    ep?.metadata?.pipewireNodeName,
    ep?.metadata?.coreAudioUid,
    ep?.metadata?.wasapiDeviceId,
  ];
  for (const raw of candidates) {
    const trimmed = typeof raw === 'string' ? raw.trim() : '';
    if (trimmed.length > 0 && !MAC_ADDRESS_RE.test(trimmed)) {
      return trimmed;
    }
  }
  return undefined;
}

export interface ClockSampleValidationResult {
  readonly valid: boolean;
  readonly error?: string;
}

const MAX_CLOCK_RTT_US = 30_000_000;
const MAX_CLOCK_ABS_US = 1e15;

/**
 * Authorizes and validates external clock sample submissions (`POST /api/media/routes/:routeId/sync/clock`),
 * preventing cross-home injection, destination spoofing, NaN/Inf abuse, stale epochs, and replay.
 */
export function validateAuthorizedClockSample(input: {
  readonly actor: MediaActorContext;
  readonly authoritativeHomeId: string;
  readonly routeOwnerUserId: string;
  readonly routeDestinationDeviceIds: readonly string[];
  readonly activeTimelineEpoch: number;
  readonly deviceId: string;
  readonly sample: Partial<ClockSyncSample>;
  readonly requestedEpoch?: number;
  readonly lastAcceptedT4ByEndpoint: Map<string, number>;
}): ClockSampleValidationResult {
  if (input.actor.homeId !== input.authoritativeHomeId) {
    return { valid: false, error: 'cross_home_clock_injection_denied' };
  }
  if (input.actor.role !== 'admin' && input.actor.userId !== input.routeOwnerUserId) {
    return { valid: false, error: 'unauthorized_route_clock_observer' };
  }
  if (!input.routeDestinationDeviceIds.includes(input.deviceId)) {
    return { valid: false, error: 'clock_device_not_in_route' };
  }
  if (
    input.requestedEpoch !== undefined &&
    (!Number.isInteger(input.requestedEpoch) || input.requestedEpoch !== input.activeTimelineEpoch)
  ) {
    return { valid: false, error: 'stale_clock_epoch' };
  }
  const { t1ClientSendUs, t2ServerRecvUs, t3ServerSendUs, t4ClientRecvUs } = input.sample;
  if (
    typeof t1ClientSendUs !== 'number' ||
    typeof t2ServerRecvUs !== 'number' ||
    typeof t3ServerSendUs !== 'number' ||
    typeof t4ClientRecvUs !== 'number' ||
    !Number.isFinite(t1ClientSendUs) ||
    !Number.isFinite(t2ServerRecvUs) ||
    !Number.isFinite(t3ServerSendUs) ||
    !Number.isFinite(t4ClientRecvUs)
  ) {
    return { valid: false, error: 'non_finite_clock_timestamp' };
  }
  if (
    t1ClientSendUs < 0 ||
    t2ServerRecvUs < 0 ||
    t3ServerSendUs < 0 ||
    t4ClientRecvUs < 0 ||
    t1ClientSendUs > MAX_CLOCK_ABS_US ||
    t2ServerRecvUs > MAX_CLOCK_ABS_US ||
    t3ServerSendUs > MAX_CLOCK_ABS_US ||
    t4ClientRecvUs > MAX_CLOCK_ABS_US
  ) {
    return { valid: false, error: 'out_of_range_clock_timestamp' };
  }
  if (t4ClientRecvUs < t1ClientSendUs || t3ServerSendUs < t2ServerRecvUs) {
    return { valid: false, error: 'invalid_clock_order' };
  }
  const rttUs = t4ClientRecvUs - t1ClientSendUs - (t3ServerSendUs - t2ServerRecvUs);
  if (!Number.isFinite(rttUs) || rttUs < 0 || rttUs > MAX_CLOCK_RTT_US) {
    return { valid: false, error: 'invalid_clock_rtt' };
  }
  const prevT4 = input.lastAcceptedT4ByEndpoint.get(input.deviceId);
  if (prevT4 !== undefined && t4ClientRecvUs <= prevT4) {
    return { valid: false, error: 'replayed_or_stale_clock_sample' };
  }
  input.lastAcceptedT4ByEndpoint.set(input.deviceId, t4ClientRecvUs);
  return { valid: true };
}

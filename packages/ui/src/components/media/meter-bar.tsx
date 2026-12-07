/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { memo, useSyncExternalStore } from 'react';
import type { MediaMeterTelemetryEvent } from '@haus/core/media';
import { colorToken, corners, insets, pct, px, rgba } from '../../ir/geometry.js';
import { SolidMaterial } from '../../ir/materials.js';
import { Box, Row, Stack, Text } from '../../primitives/index.js';
import { prefersReducedMotion } from '../../primitives/kit/spring.js';

const meterStore = new Map<string, MediaMeterTelemetryEvent>();
const routeListeners = new Map<string, Set<() => void>>();

/**
 * Publishes throttled Hub audio-level telemetry into an isolated per-route external store.
 * Updating a route's meter ONLY rerenders the corresponding `MediaMeterLeaf`, never parent cards.
 */
export function publishMediaMeterEvent(event: MediaMeterTelemetryEvent): void {
  meterStore.set(event.routeId, event);
  const listeners = routeListeners.get(event.routeId);
  if (listeners) {
    for (const fn of listeners) fn();
  }
}

export function clearMediaMeterEvent(routeId: string): void {
  if (!meterStore.delete(routeId)) return;
  const listeners = routeListeners.get(routeId);
  if (listeners) {
    for (const fn of listeners) fn();
  }
}

export function ingestHubMediaMetersStateChanges(
  stateChanges?: Readonly<Record<string, Record<string, unknown>>>,
): void {
  if (!stateChanges) return;
  for (const [routeId, raw] of Object.entries(stateChanges)) {
    if (!raw || typeof raw !== 'object') continue;
    const channels = Array.isArray(raw.channels)
      ? raw.channels
          .filter(
            (c): c is { peak: number; rms: number } =>
              Boolean(c) &&
              typeof c === 'object' &&
              typeof (c as { peak?: unknown }).peak === 'number' &&
              typeof (c as { rms?: unknown }).rms === 'number',
          )
          .map((c) => ({ peak: c.peak, rms: c.rms }))
      : [];
    publishMediaMeterEvent({
      routeId: typeof raw.routeId === 'string' ? raw.routeId : routeId,
      timestampMs: typeof raw.timestampMs === 'number' ? raw.timestampMs : Date.now(),
      active: Boolean(raw.active),
      channels,
      peakDbfs: typeof raw.peakDbfs === 'number' ? raw.peakDbfs : -120,
      rmsDbfs: typeof raw.rmsDbfs === 'number' ? raw.rmsDbfs : -120,
      ...(typeof raw.driftPpm === 'number' ? { driftPpm: raw.driftPpm } : {}),
      ...(typeof raw.underruns === 'number' ? { underruns: raw.underruns } : {}),
    });
  }
}

export function subscribeRouteMeter(routeId: string, listener: () => void): () => void {
  let set = routeListeners.get(routeId);
  if (!set) {
    set = new Set();
    routeListeners.set(routeId, set);
  }
  set.add(listener);
  return () => {
    set?.delete(listener);
    if (set && set.size === 0) routeListeners.delete(routeId);
  };
}

export function getRouteMeter(routeId: string): MediaMeterTelemetryEvent | undefined {
  return meterStore.get(routeId);
}

function dbfsToBarPct(linearLevel: number): number {
  if (!Number.isFinite(linearLevel) || linearLevel <= 0.0001) return 0;
  const db = 20 * Math.log10(Math.min(1, linearLevel));
  return Math.max(0, Math.min(100, ((db + 60) / 60) * 100));
}

/**
 * Isolated VU level meter leaf.
 * Displays real channel peak/RMS bars ONLY when `active === true` and genuine signal flows;
 * never animates fake waveforms when silent or stopped.
 */
export const MediaMeterLeaf = memo(function MediaMeterLeaf({
  routeId,
  snapshot,
  compact = false,
}: {
  readonly routeId: string;
  readonly snapshot?: MediaMeterTelemetryEvent;
  readonly compact?: boolean;
}) {
  const live = useSyncExternalStore(
    (cb) => subscribeRouteMeter(routeId, cb),
    () => getRouteMeter(routeId),
    () => getRouteMeter(routeId),
  );
  const meter = snapshot ?? live;
  if (!meter || !meter.active || meter.channels.length === 0) {
    return null;
  }

  const reduced = prefersReducedMotion();
  const visibleChannels = meter.channels.slice(0, compact ? 2 : 6);
  const peakText = meter.peakDbfs <= -90 ? '-∞ dBFS' : `${meter.peakDbfs.toFixed(1)} dBFS`;

  return (
    <Stack
      id={`media-meter-${routeId}`}
      gapPx={4}
      role="meter"
      ariaLabel={`Live signal level ${peakText}`}
      style={{
        layout: {
          width: pct(100),
          padding: compact ? insets(6, 8) : insets(8, 10),
        },
        material: new SolidMaterial(colorToken('surface')),
        border: { width: 1, color: colorToken('borderSubtle') },
        corners: corners(10),
      }}
    >
      <Row justify="between" align="center" style={{ layout: { width: pct(100) } }}>
        <Text size={10} weight={600} tone="muted">
          LIVE SIGNAL
        </Text>
        <Text size={10} tone="muted" mono>
          {`${peakText}${meter.driftPpm !== undefined ? ` · ${meter.driftPpm.toFixed(1)} ppm` : ''}`}
        </Text>
      </Row>
      <Stack gapPx={3} style={{ layout: { width: pct(100) } }}>
        {visibleChannels.map((ch, idx) => {
          const rmsPct = dbfsToBarPct(ch.rms);
          const peakPct = dbfsToBarPct(ch.peak);
          const clipping = ch.peak >= 0.98;
          return (
            <Box
              key={idx}
              style={{
                layout: {
                  width: pct(100),
                  height: px(compact ? 4 : 5),
                  position: 'relative',
                  overflow: 'hidden',
                },
                material: new SolidMaterial(colorToken('surfaceSecondary')),
                corners: corners(3),
              }}
            >
              <Box
                style={{
                  layout: { width: pct(peakPct), height: pct(100), overflow: 'hidden' },
                  material: new SolidMaterial(
                    clipping ? rgba(255, 69, 58, 0.72) : rgba(48, 209, 88, 0.35),
                  ),
                  corners: corners(3),
                  ...(reduced ? {} : { transitionMs: 80 }),
                }}
              >
                <Box
                  style={{
                    layout: {
                      width: pct(peakPct > 0 ? Math.min(100, (rmsPct / peakPct) * 100) : 0),
                      height: pct(100),
                    },
                    material: new SolidMaterial(
                      clipping ? rgba(255, 69, 58, 0.95) : rgba(48, 209, 88, 0.88),
                    ),
                    corners: corners(3),
                    ...(reduced ? {} : { transitionMs: 80 }),
                  }}
                />
              </Box>
            </Box>
          );
        })}
      </Stack>
    </Stack>
  );
});

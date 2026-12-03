/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { useState } from 'react';
import {
  PLAYBACK_MODE_POLICIES,
  type PlaybackModeId,
  type SyncUiStatus,
} from '@haus/core/media';
import { colorToken, corners, insets, pct, px, rgba } from '../../ir/geometry.js';
import { SolidMaterial } from '../../ir/materials.js';
import { HausButton, Pressable, Row, Stack, Text } from '../../primitives/index.js';
import { UiIcon } from '../icon.js';

export interface SyncEndpointUiMetric {
  readonly endpointId: string;
  readonly physicalDeviceId: string;
  readonly label: string;
  readonly protocol: string;
  readonly effectiveLatencyMs: number | null;
  readonly latencyKnown: boolean;
  readonly compensationDelayMs: number;
  readonly manualOffsetMs: number;
  readonly totalEffectiveGroupDelayMs: number | null;
  readonly driftPpm: number;
  readonly smoothedErrorMs: number;
  readonly confidence: number;
  readonly measurementSource: string;
  readonly calibrationStatus: 'calibrated' | 'uncalibrated' | 'invalidated';
  readonly resyncCount: number;
  readonly status: SyncUiStatus;
}

export interface GroupSyncUiTelemetry {
  readonly routeId: string;
  readonly playbackMode: PlaybackModeId;
  readonly status: SyncUiStatus;
  readonly statusSummary: string;
  readonly targetGroupLatencyMs: number;
  readonly maxObservedSkewMs: number;
  readonly clockLeaderId: string;
  readonly warnings: readonly string[];
  readonly endpoints: readonly SyncEndpointUiMetric[];
}

export interface MediaSyncStatusBarProps {
  readonly telemetry?: GroupSyncUiTelemetry;
  readonly selectedPlaybackMode?: PlaybackModeId;
  readonly onChangePlaybackMode?: (mode: PlaybackModeId) => void;
  readonly onAdjustManualOffset?: (deviceId: string, nextOffsetMs: number) => void;
  readonly onOpenCalibration?: () => void;
}

const STATUS_META: Readonly<
  Record<SyncUiStatus, { readonly label: string; readonly bg: string }>
> = {
  synchronized: { label: 'Synchronized', bg: 'rgba(48, 209, 88, 0.16)' },
  synchronizing: { label: 'Synchronizing', bg: 'rgba(10, 132, 255, 0.16)' },
  calibrating: { label: 'Calibrating', bg: 'rgba(10, 132, 255, 0.2)' },
  'limited-sync': { label: 'Limited synchronization', bg: 'rgba(255, 214, 10, 0.16)' },
  'unknown-latency': { label: 'Unknown latency', bg: 'rgba(255, 214, 10, 0.18)' },
  reconnecting: { label: 'Reconnecting', bg: 'rgba(255, 159, 10, 0.18)' },
  'calibration-recommended': { label: 'Calibration recommended', bg: 'rgba(255, 214, 10, 0.18)' },
  'incompatible-latency-budget': { label: 'Latency budget exceeded', bg: 'rgba(255, 69, 58, 0.18)' },
  'calibration-failed': { label: 'Calibration failed', bg: 'rgba(255, 69, 58, 0.2)' },
};

const MODE_ORDER: readonly PlaybackModeId[] = [
  'automatic',
  'synchronized-music',
  'cinema',
  'low-latency',
  'bit-perfect',
];

/**
 * Calm, plain-language synchronization status bar with an optional collapsible
 * Advanced Synchronization Inspector for latency, compensation delay, drift ppm,
 * confidence, manual lip-sync offset, and one-tap acoustic calibration.
 */
export function MediaSyncStatusBar({
  telemetry,
  selectedPlaybackMode,
  onChangePlaybackMode,
  onAdjustManualOffset,
  onOpenCalibration,
}: MediaSyncStatusBarProps) {
  const [showAdvanced, setShowAdvanced] = useState(false);

  const activeStatus: SyncUiStatus = telemetry?.status ?? 'synchronizing';
  const meta = STATUS_META[activeStatus];
  const activeMode: PlaybackModeId =
    telemetry?.playbackMode ?? selectedPlaybackMode ?? 'automatic';

  return (
    <Stack
      id="media-sync-status-card"
      gapPx={10}
      style={{
        layout: { width: pct(100), padding: insets(12, 14) },
        material: new SolidMaterial(colorToken('surfaceSecondary')),
        border: { width: 1, color: colorToken('borderSubtle') },
        corners: corners(16),
      }}
    >
      <Row justify="between" align="center" gapPx={10} wrap>
        <Row align="center" gapPx={10} wrap>
          <Row
            id="media-sync-status-pill"
            align="center"
            gapPx={6}
            style={{
              layout: { padding: insets(4, 10) },
              material: new SolidMaterial(
                activeStatus === 'synchronized'
                  ? rgba(48, 209, 88, 0.18)
                  : activeStatus === 'calibration-recommended' || activeStatus === 'limited-sync'
                    ? rgba(255, 214, 10, 0.18)
                    : rgba(10, 132, 255, 0.18),
              ),
              corners: corners(999, 'round'),
            }}
          >
            <UiIcon name="activity" size={12} />
            <Text size={11.5} weight={600}>
              {meta.label}
            </Text>
          </Row>
          <Text size={12} tone="muted">
            {telemetry?.statusSummary ?? 'Select speakers to begin synchronized playback.'}
          </Text>
        </Row>

        <Row align="center" gapPx={8} wrap>
          {onOpenCalibration && (
            <HausButton
              id="open-acoustic-calibration"
              size="sm"
              variant={activeStatus === 'calibration-recommended' ? 'primary' : 'secondary'}
              onPress={onOpenCalibration}
            >
              <Row align="center" gapPx={6}>
                <UiIcon name="qr-code" size={13} />
                <Text size={11.5} weight={600}>
                  Calibrate
                </Text>
              </Row>
            </HausButton>
          )}
          <HausButton
            id="toggle-sync-advanced-inspector"
            size="sm"
            variant="ghost"
            onPress={() => setShowAdvanced((v) => !v)}
          >
            <Row align="center" gapPx={4}>
              <Text size={11.5} tone="muted">
                {showAdvanced ? 'Hide Details' : 'Details'}
              </Text>
              <UiIcon name={showAdvanced ? 'chevron-up' : 'chevron-down'} size={13} />
            </Row>
          </HausButton>
        </Row>
      </Row>

      {onChangePlaybackMode && (
        <Row gapPx={6} wrap>
          {MODE_ORDER.map((modeId) => {
            const policy = PLAYBACK_MODE_POLICIES[modeId];
            const selected = activeMode === modeId;
            return (
              <Pressable
                key={modeId}
                id={`playback-mode-${modeId}`}
                role="button"
                ariaPressed={selected}
                onActivate={() => onChangePlaybackMode(modeId)}
                style={{
                  layout: { padding: insets(5, 10) },
                  material: new SolidMaterial(
                    selected ? rgba(255, 255, 255, 0.15) : rgba(255, 255, 255, 0.04),
                  ),
                  border: {
                    width: 1,
                    color: selected ? colorToken('border') : colorToken('borderSubtle'),
                  },
                  corners: corners(999, 'round'),
                }}
              >
                <Text size={11} weight={selected ? 600 : 500}>
                  {policy.label}
                </Text>
              </Pressable>
            );
          })}
        </Row>
      )}

      {telemetry && telemetry.warnings.length > 0 && (
        <Stack gapPx={4}>
          {telemetry.warnings.map((w, idx) => (
            <Text key={idx} size={11.5} tone="accent">
              {w}
            </Text>
          ))}
        </Stack>
      )}

      {showAdvanced && telemetry && (
        <Stack
          id="media-sync-advanced-panel"
          gapPx={8}
          style={{
            layout: { width: pct(100), padding: insets(10, 12) },
            material: new SolidMaterial(colorToken('surface')),
            border: { width: 1, color: colorToken('borderSubtle') },
            corners: corners(12),
          }}
        >
          <Row justify="between" align="center" wrap gapPx={8}>
            <Text size={11.5} weight={600}>
              {`Group Target Latency: ${Math.round(telemetry.targetGroupLatencyMs)} ms · Max Skew: ${telemetry.maxObservedSkewMs.toFixed(2)} ms`}
            </Text>
            <Text size={11} tone="muted" mono>
              {`Clock Leader: ${telemetry.clockLeaderId}`}
            </Text>
          </Row>

          {telemetry.endpoints.map((ep) => (
            <Row
              key={ep.endpointId}
              justify="between"
              align="center"
              gapPx={10}
              wrap
              style={{
                layout: { width: pct(100), padding: insets(8, 10) },
                material: new SolidMaterial(rgba(255, 255, 255, 0.03)),
                corners: corners(10),
              }}
            >
              <Stack gapPx={2} style={{ layout: { flexGrow: 1, minWidth: px(180) } }}>
                <Text size={12} weight={600}>
                  {`${ep.label} (${ep.protocol})`}
                </Text>
                <Text size={11} tone="muted" mono>
                  {`Base: ${ep.effectiveLatencyMs !== null ? `${ep.effectiveLatencyMs.toFixed(1)} ms` : 'Unknown'} · Delay: +${ep.compensationDelayMs.toFixed(1)} ms · Drift: ${ep.driftPpm >= 0 ? '+' : ''}${ep.driftPpm.toFixed(1)} ppm · Err: ${ep.smoothedErrorMs.toFixed(2)} ms`}
                </Text>
                <Text size={10.5} tone="muted">
                  {`Source: ${ep.measurementSource} · Confidence: ${Math.round(ep.confidence * 100)}% · Calibration: ${ep.calibrationStatus}`}
                </Text>
              </Stack>

              {onAdjustManualOffset && (
                <Row align="center" gapPx={6}>
                  <HausButton
                    size="sm"
                    variant="secondary"
                    onPress={() =>
                      onAdjustManualOffset(ep.physicalDeviceId, ep.manualOffsetMs - 10)
                    }
                  >
                    <Text size={11} mono>
                      -10ms
                    </Text>
                  </HausButton>
                  <Text size={11} mono>
                    {`${ep.manualOffsetMs >= 0 ? '+' : ''}${ep.manualOffsetMs}ms`}
                  </Text>
                  <HausButton
                    size="sm"
                    variant="secondary"
                    onPress={() =>
                      onAdjustManualOffset(ep.physicalDeviceId, ep.manualOffsetMs + 10)
                    }
                  >
                    <Text size={11} mono>
                      +10ms
                    </Text>
                  </HausButton>
                </Row>
              )}
            </Row>
          ))}
        </Stack>
      )}
    </Stack>
  );
}

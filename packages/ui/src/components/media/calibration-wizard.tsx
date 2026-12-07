/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type { CalibrationCaptureMode, CalibrationSessionSnapshot } from '@haus/core/media';
import { colorToken, corners, insets, pct, px, rgba } from '../../ir/geometry.js';
import { SolidMaterial } from '../../ir/materials.js';
import {
  Box,
  HausButton,
  Pressable,
  Row,
  Stack,
  Text,
  VectorGraphic,
} from '../../primitives/index.js';
import { UiIcon } from '../icon.js';

export interface CalibrationQrSvgData {
  readonly size: number;
  readonly path: string;
}

export interface AcousticCalibrationWizardProps {
  readonly session?: CalibrationSessionSnapshot;
  readonly qr?: CalibrationQrSvgData;
  readonly selectedMode: CalibrationCaptureMode;
  readonly onSelectMode: (mode: CalibrationCaptureMode) => void;
  readonly onStartSession: (mode: CalibrationCaptureMode) => void;
  readonly onCancelSession: () => void;
  readonly onClose: () => void;
  readonly onCopyUrl?: (url: string) => void;
}

const CAPTURE_MODES: ReadonlyArray<{
  readonly id: CalibrationCaptureMode;
  readonly label: string;
  readonly subtitle: string;
}> = [
  {
    id: 'mobile-browser',
    label: 'Phone Browser (QR)',
    subtitle: 'No app needed — scan with iOS or Android camera',
  },
  {
    id: 'mobile-app',
    label: 'Haus Mobile App',
    subtitle: 'Opens directly in Haus on your phone',
  },
  {
    id: 'desktop-mic',
    label: 'This Computer Mic',
    subtitle: 'Uses this device’s built-in or USB microphone',
  },
];

const STAGE_COPY: Readonly<Record<CalibrationSessionSnapshot['stage'], string>> = {
  'waiting-for-mic': 'Scan the QR code with your phone and place it where you listen.',
  'ambient-check': 'Listening briefly to check room noise level…',
  'speaker-identify': 'Identifying each speaker with a soft tone…',
  measuring: 'Measuring acoustic arrival timing across your speakers…',
  verifying: 'Applying delay compensation and verifying alignment…',
  completed: 'Speakers are aligned and your calibration profile is saved.',
  failed: 'Some speakers could not be measured cleanly. Try reducing room noise and retry.',
  cancelled: 'Calibration cancelled. Microphone capture stopped.',
};

/**
 * Guided cross-device acoustic latency calibration panel rendered identically across
 * Electron, GPUIX, and Mobile. Supports Phone Browser QR handoff, Haus Mobile App deep links,
 * and direct desktop microphone measurement with synchronized live progress.
 */
export function AcousticCalibrationWizard({
  session,
  qr,
  selectedMode,
  onSelectMode,
  onStartSession,
  onCancelSession,
  onClose,
  onCopyUrl,
}: AcousticCalibrationWizardProps) {
  const activeUrl =
    session && selectedMode === 'mobile-app' ? session.deepLinkUrl : session?.browserUrl;

  return (
    <Stack
      id="acoustic-calibration-wizard"
      gapPx={14}
      style={{
        layout: { width: pct(100), padding: insets(16, 18) },
        material: new SolidMaterial(colorToken('surfaceSecondary')),
        border: { width: 1, color: colorToken('border') },
        corners: corners(18),
      }}
    >
      <Row justify="between" align="center" gapPx={10} wrap>
        <Stack gapPx={2}>
          <Row align="center" gapPx={8}>
            <UiIcon name="qr-code" size={16} />
            <Text size={14.5} weight={600}>
              Acoustic Latency Calibration
            </Text>
          </Row>
          <Text size={12} tone="muted">
            {session
              ? STAGE_COPY[session.stage]
              : 'Place your phone at your listening position to align mixed speakers automatically.'}
          </Text>
        </Stack>

        <Row align="center" gapPx={8}>
          {session?.recordingActive && (
            <Row
              id="calibration-mic-recording-pill"
              align="center"
              gapPx={6}
              style={{
                layout: { padding: insets(4, 10) },
                material: new SolidMaterial(rgba(255, 69, 58, 0.2)),
                corners: corners(999, 'round'),
              }}
            >
              <UiIcon name="mic" size={12} />
              <Text size={11} weight={600}>
                Mic Active
              </Text>
            </Row>
          )}
          <HausButton id="close-calibration-wizard" size="sm" variant="plain" onPress={onClose}>
            Done
          </HausButton>
        </Row>
      </Row>

      {!session && (
        <>
          <Row gapPx={8} wrap>
            {CAPTURE_MODES.map((m) => {
              const active = selectedMode === m.id;
              return (
                <Pressable
                  key={m.id}
                  id={`calibration-mode-${m.id}`}
                  role="button"
                  ariaPressed={active}
                  onActivate={() => onSelectMode(m.id)}
                  style={{
                    layout: { flexGrow: 1, minWidth: px(160), padding: insets(10, 12) },
                    material: new SolidMaterial(
                      active ? rgba(10, 132, 255, 0.16) : colorToken('surface'),
                    ),
                    border: {
                      width: 1,
                      color: active ? colorToken('border') : colorToken('borderSubtle'),
                    },
                    corners: corners(12),
                  }}
                >
                  <Stack gapPx={2}>
                    <Text size={12.5} weight={600}>
                      {m.label}
                    </Text>
                    <Text size={11} tone="muted">
                      {m.subtitle}
                    </Text>
                  </Stack>
                </Pressable>
              );
            })}
          </Row>

          <Row justify="end" gapPx={8}>
            <HausButton
              id="start-calibration-session"
              size="sm"
              variant="filled"
              onPress={() => onStartSession(selectedMode)}
            >
              Start Calibration
            </HausButton>
          </Row>
        </>
      )}

      {session && (
        <Stack gapPx={12}>
          {selectedMode !== 'desktop-mic' && session.stage === 'waiting-for-mic' && (
            <Row gapPx={16} align="center" wrap>
              {qr && (
                <Box
                  id="calibration-qr-graphic"
                  style={{
                    layout: { width: px(152), height: px(152), flexShrink: 0, overflow: 'hidden' },
                    corners: corners(14),
                    border: { width: 1, color: colorToken('borderSubtle') },
                    material: new SolidMaterial(colorToken('card')),
                  }}
                >
                  <VectorGraphic
                    viewWidth={qr.size}
                    viewHeight={qr.size}
                    background="white"
                    role="img"
                    ariaLabel="Scan QR code to calibrate speakers with your phone"
                    shapeRendering="crispEdges"
                    style={{ layout: { width: px(152), height: px(152) } }}
                    paths={[{ d: qr.path, fill: 'black' }]}
                  />
                </Box>
              )}
              <Stack gapPx={8} style={{ layout: { flexGrow: 1, minWidth: px(200) } }}>
                <Text size={12.5} weight={600}>
                  Scan with your phone camera
                </Text>
                <Text size={11.5} tone="muted">
                  This QR code carries a short-lived calibration token scoped exclusively to this
                  measurement session. It cannot access your home, devices, or cameras.
                </Text>
                {(session.secureContextRequired || session.qrReachableFromPhone === false) && (
                  <Text size={11.5} tone="accent">
                    {session.qrReachabilityReason ??
                      'Mobile browser microphone capture requires HTTPS. Use your Haus HTTPS address, the Haus Mobile App, or This Computer Mic.'}
                  </Text>
                )}
                {session.selfSignedTls && !session.secureContextRequired && (
                  <Text size={11} tone="muted">
                    Using automatic Hub local HTTPS. On your phone browser, tap Continue / Accept
                    local certificate when prompted so microphone access is enabled.
                  </Text>
                )}
                {activeUrl && onCopyUrl && (
                  <Row gapPx={8} align="center">
                    <HausButton
                      id="copy-calibration-link"
                      size="sm"
                      variant="plain"
                      onPress={() => onCopyUrl(activeUrl)}
                    >
                      Copy Calibration Link
                    </HausButton>
                  </Row>
                )}
              </Stack>
            </Row>
          )}

          {session.ambientNoiseDbfs !== undefined && (
            <Text size={11.5} tone="muted" mono>
              {`Ambient Room Noise: ${session.ambientNoiseDbfs.toFixed(1)} dBFS (${session.ambientNoiseAcceptable ? 'Quiet enough' : 'Too loud'})`}
            </Text>
          )}

          <Stack gapPx={6}>
            {session.targets.map((t) => (
              <Row
                key={t.endpointId}
                justify="between"
                align="center"
                style={{
                  layout: { width: pct(100), padding: insets(8, 12) },
                  material: new SolidMaterial(colorToken('surface')),
                  corners: corners(10),
                }}
              >
                <Stack gapPx={1}>
                  <Text size={12} weight={600}>
                    {t.label}
                  </Text>
                  <Text size={11} tone="muted">
                    {t.status === 'measured'
                      ? `Measured · Confidence ${Math.round((t.confidence ?? 0) * 100)}% · SNR ${(t.snrDb ?? 0).toFixed(1)} dB`
                      : t.errorReason
                        ? `Failed: ${t.errorReason}`
                        : t.status}
                  </Text>
                </Stack>
                <Text size={11.5} weight={600} mono>
                  {t.computedCompensationDelayMs !== undefined
                    ? `+${t.computedCompensationDelayMs.toFixed(1)} ms`
                    : t.measuredRelativeMs !== undefined
                      ? `${t.measuredRelativeMs.toFixed(1)} ms`
                      : t.status}
                </Text>
              </Row>
            ))}
          </Stack>

          {session.stage === 'completed' && session.verificationResidualMs !== undefined && (
            <Row align="center" gapPx={6}>
              <UiIcon name="check" size={14} />
              <Text size={12} weight={600}>
                {`Verification complete · Residual alignment ${session.verificationResidualMs.toFixed(2)} ms · ${session.savedProfileIds.length} profile(s) saved.`}
              </Text>
            </Row>
          )}

          {session.errorMessage && session.stage !== 'completed' && (
            <Text size={11.5} tone="critical">
              {session.errorMessage}
            </Text>
          )}

          <Row justify="end" gapPx={8}>
            {session.stage !== 'completed' && session.stage !== 'cancelled' && (
              <HausButton
                id="cancel-calibration-session"
                size="sm"
                variant="plain"
                onPress={onCancelSession}
              >
                Stop & Cancel
              </HausButton>
            )}
          </Row>
        </Stack>
      )}
    </Stack>
  );
}

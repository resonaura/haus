/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useEffect, useState, type ReactNode } from 'react';
import {
  Box,
  HausButton,
  HausCode,
  HausSwitch,
  Row,
  SelectInput,
  Stack,
  Text,
  VectorGraphic,
} from '../../primitives/index.js';
import { corners, insets, pct, px, rgba } from '../../ir/geometry.js';
import { SolidMaterial } from '../../ir/materials.js';
import { UiIcon } from '../icon.js';
import { surfaceCardStyle, inkText, mutedText } from './settings-controls.js';

export interface CameraHomeKitQrData {
  readonly size: number;
  readonly path: string;
}

export function cameraHomeKitLabel(
  enabled: boolean,
  paired: boolean,
  state?: string,
  pairing = false,
) {
  return enabled
    ? paired
      ? 'Paired'
      : state === 'pairing' || pairing
        ? 'Pairing'
        : state === 'unavailable'
          ? 'Waiting'
          : 'On'
    : undefined;
}

export function CameraHomeKitCard({
  enabled,
  loaded,
  pending,
  status,
  onToggle,
  children,
}: {
  readonly enabled: boolean;
  readonly loaded: boolean;
  readonly pending: boolean;
  readonly status?: string;
  readonly onToggle: (enabled: boolean) => void;
  readonly children?: ReactNode;
}) {
  return (
    <Stack gapPx={10} style={surfaceCardStyle}>
      <Row justify="between" align="center" style={{ layout: { width: pct(100) } }}>
        <Text size={12.5} weight={600} style={inkText}>
          Apple Home
        </Text>
        <Row align="center" gapPx={8}>
          {status && (
            <Text size={11} style={mutedText}>
              {status}
            </Text>
          )}
          <HausSwitch
            id="camera-homekit-toggle"
            aria-label="Apple Home"
            checked={enabled}
            disabled={pending || !loaded}
            onChange={onToggle}
          />
        </Row>
      </Row>
      <Text size={11} style={mutedText}>
        {loaded
          ? 'Live video, sound and Secure Video events from your camera’s shared activity sensor. Haus Hub keeps the Apple Home connection.'
          : 'Update Haus Hub to set up Apple Home cameras.'}
      </Text>
      {children}
    </Stack>
  );
}

export function CameraHomeKitActions({
  paired,
  state,
  message,
  prebufferReady,
  processorName,
  processor,
  processorOptions,
  code,
  qr,
  pending,
  onChangeProcessor,
  onPair,
  onStopPairing,
  onReset,
}: {
  readonly paired?: boolean;
  readonly state?: string;
  readonly message?: string;
  readonly prebufferReady?: boolean;
  readonly processorName?: string;
  readonly processor?: string;
  readonly processorOptions?: readonly { readonly value: string; readonly label: string }[];
  readonly code?: string;
  readonly qr?: CameraHomeKitQrData;
  readonly pending: boolean;
  readonly onChangeProcessor?: (processor: string) => void;
  readonly onPair?: () => void;
  readonly onStopPairing?: () => void;
  readonly onReset?: () => void;
}) {
  const [confirm, setConfirm] = useState(false);
  useEffect(() => setConfirm(false), [paired]);
  const statusHeading = paired
    ? 'Connected to Apple Home'
    : state === 'pairing' || code
      ? 'Ready to pair'
      : state === 'unavailable'
        ? 'Waiting for media'
        : 'Ready for setup';
  const statusBody =
    message ??
    (prebufferReady
      ? `Pre-event footage ready${processorName ? ` on ${processorName}` : ''}.`
      : 'Recording and audio preferences are managed in Apple Home.');

  return (
    <Stack gapPx={10} style={{ layout: { width: pct(100) } }}>
      {onChangeProcessor && processorOptions && processorOptions.length > 0 && (
        <Stack gapPx={5} style={{ layout: { width: pct(100) } }}>
          <Text size={11} weight={500} style={mutedText}>
            Video processing
          </Text>
          <SelectInput
            id="camera-homekit-processor"
            ariaLabel="Video processing"
            value={processor ?? 'auto'}
            disabled={pending}
            options={[...processorOptions]}
            onChange={onChangeProcessor}
            style={{
              layout: { width: pct(100), minWidth: px(0), height: px(30), padding: insets(4, 9) },
              typography: { size: 11, weight: 500 },
            }}
          />
        </Stack>
      )}

      <Row
        align="start"
        gapPx={9}
        style={{
          layout: { width: pct(100), padding: insets(9, 11) },
          corners: corners(11),
          material: new SolidMaterial(rgba(255, 255, 255, 0.06)),
          border: { width: 1, color: rgba(255, 255, 255, 0.1) },
        }}
      >
        <Box style={{ layout: { padding: insets(2, 0, 0, 0), flexShrink: 0 } }}>
          <UiIcon name="shield-check" size={16} color="rgba(255, 255, 255, 0.88)" />
        </Box>
        <Stack gapPx={2} style={{ layout: { flexGrow: 1, flexShrink: 1, minWidth: px(0) } }}>
          <Text size={11.5} weight={600} style={inkText}>
            {statusHeading}
          </Text>
          <Text size={10.5} style={mutedText}>
            {statusBody}
          </Text>
        </Stack>
      </Row>

      {!paired && !code && onPair && (
        <HausButton
          id="camera-homekit-pair"
          variant="secondary"
          disabled={pending}
          onPress={onPair}
        >
          Add to Apple Home
        </HausButton>
      )}

      {!paired && code && (
        <Stack
          gapPx={10}
          style={{
            layout: { width: pct(100), padding: insets(12), alignItems: 'center' },
            corners: corners(12),
            material: new SolidMaterial(rgba(255, 255, 255, 0.06)),
            border: { width: 1, color: rgba(255, 255, 255, 0.12) },
          }}
        >
          {qr && (
            <Box
              style={{
                layout: { width: px(148), height: px(148), overflow: 'hidden' },
                corners: corners(10),
                material: new SolidMaterial(rgba(255, 255, 255, 1)),
              }}
            >
              <VectorGraphic
                id="camera-homekit-qr"
                preserveColors
                viewWidth={qr.size}
                viewHeight={qr.size}
                background="white"
                role="img"
                ariaLabel="Apple Home pairing QR code"
                shapeRendering="crispEdges"
                style={{ layout: { width: px(148), height: px(148) } }}
                paths={[{ d: qr.path, fill: 'black' }]}
              />
            </Box>
          )}
          <Text size={11} style={mutedText}>
            On your iPhone or iPad, open Home → Add Accessory and scan this QR code, or enter the
            setup code manually.
          </Text>
          <HausCode ariaLabel="HomeKit setup code">{code}</HausCode>
          <Text size={10} style={mutedText}>
            Pairing stays open for 10 minutes. An Apple home hub and iCloud+ enable Secure Video
            recording.
          </Text>
          {onStopPairing && (
            <HausButton
              id="camera-homekit-stop-pair"
              variant="ghost"
              size="sm"
              disabled={pending}
              onPress={onStopPairing}
            >
              Stop pairing
            </HausButton>
          )}
        </Stack>
      )}

      {paired &&
        onReset &&
        (confirm ? (
          <Stack gapPx={8} style={{ layout: { width: pct(100) } }}>
            <Text size={11} style={mutedText}>
              Resetting disconnects this camera from every paired Apple Home controller. Remove the
              old camera from Apple Home before adding it again.
            </Text>
            <Row gapPx={8} wrap>
              <HausButton
                id="camera-homekit-reset-confirm"
                variant="danger"
                disabled={pending}
                onPress={() => {
                  setConfirm(false);
                  onReset();
                }}
              >
                Reset pairing
              </HausButton>
              <HausButton variant="secondary" disabled={pending} onPress={() => setConfirm(false)}>
                Cancel
              </HausButton>
            </Row>
          </Stack>
        ) : (
          <HausButton
            id="camera-homekit-reset"
            variant="secondary"
            disabled={pending}
            onPress={() => setConfirm(true)}
          >
            Manage pairing
          </HausButton>
        ))}
    </Stack>
  );
}

/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type {
  BluetoothAdapterDescriptor,
  BluetoothAudioDevice,
  BluetoothReceiverState,
} from '@haus/core/media';
import { colorToken, corners, insets, pct, px, rgba } from '../../ir/geometry.js';
import { SolidMaterial } from '../../ir/materials.js';
import { HausButton, Row, Stack, Text } from '../../primitives/index.js';
import { UiIcon } from '../icon.js';

export interface BluetoothAudioUiState {
  readonly hubId: string;
  readonly adapters: readonly BluetoothAdapterDescriptor[];
  readonly devices: readonly BluetoothAudioDevice[];
  readonly receiver: BluetoothReceiverState;
}

export interface BluetoothAudioPanelProps {
  readonly state?: BluetoothAudioUiState;
  readonly scanning?: boolean;
  readonly onRefresh?: () => void;
  readonly onToggleScan?: (adapterId: string, enabled: boolean) => void;
  readonly onPairDevice?: (adapterId: string, address: string) => void;
  readonly onConnectDevice?: (adapterId: string, address: string) => void;
  readonly onDisconnectDevice?: (adapterId: string, address: string) => void;
  readonly onForgetDevice?: (adapterId: string, address: string) => void;
  readonly onToggleReceiverEnabled?: (enabled: boolean) => void;
  readonly onOpenReceiverPairingWindow?: () => void;
  readonly onCalibrateDevice?: (deviceId: string) => void;
}

/**
 * Integrated distributed Bluetooth audio management & Hub Bluetooth receiver panel.
 * Explicit user pairing only — never auto-pairs nearby Bluetooth devices.
 */
export function BluetoothAudioPanel({
  state,
  scanning = false,
  onRefresh,
  onToggleScan,
  onPairDevice,
  onConnectDevice,
  onDisconnectDevice,
  onForgetDevice,
  onToggleReceiverEnabled,
  onOpenReceiverPairingWindow,
  onCalibrateDevice,
}: BluetoothAudioPanelProps) {
  const defaultAdapterId = state?.adapters[0]?.adapterId ?? 'hci0';
  const devices = state?.devices ?? [];
  const receiver = state?.receiver;

  return (
    <Stack id="bluetooth-audio-panel" gapPx={14} style={{ layout: { width: pct(100) } }}>
      <Row
        justify="between"
        align="center"
        gapPx={10}
        wrap
        style={{
          layout: { width: pct(100), padding: insets(14, 16) },
          material: new SolidMaterial(colorToken('surfaceSecondary')),
          border: { width: 1, color: colorToken('borderSubtle') },
          corners: corners(16),
        }}
      >
        <Stack gapPx={2} style={{ layout: { flexGrow: 1, minWidth: px(200) } }}>
          <Row align="center" gapPx={8}>
            <UiIcon name="radio" size={15} />
            <Text size={13.5} weight={600}>
              Bluetooth Speakers & Headphones
            </Text>
          </Row>
          <Text size={11.5} tone="muted">
            {state && state.adapters.length > 0
              ? `${state.adapters.length} Hub adapter${state.adapters.length === 1 ? '' : 's'} ready · Pair or connect speakers directly to your Haus Hubs.`
              : 'Discover and connect paired Bluetooth audio endpoints across your Haus Hubs.'}
          </Text>
        </Stack>

        <Row align="center" gapPx={8}>
          {onToggleScan && (
            <HausButton
              id="bluetooth-scan-toggle"
              size="sm"
              variant={scanning ? 'primary' : 'secondary'}
              onPress={() => onToggleScan(defaultAdapterId, !scanning)}
            >
              <Text size={11.5} weight={600}>
                {scanning ? 'Stop Scan' : 'Scan Nearby'}
              </Text>
            </HausButton>
          )}
          {onRefresh && (
            <HausButton id="bluetooth-refresh" size="sm" variant="ghost" onPress={onRefresh}>
              <UiIcon name="refresh-cw" size={14} />
            </HausButton>
          )}
        </Row>
      </Row>

      {devices.length === 0 ? (
        <Stack
          gapPx={4}
          style={{
            layout: { width: pct(100), padding: insets(18) },
            material: new SolidMaterial(colorToken('surfaceSecondary')),
            corners: corners(16),
          }}
        >
          <Text size={13} weight={600}>
            No Bluetooth audio devices discovered yet
          </Text>
          <Text size={11.5} tone="muted">
            Put a Bluetooth speaker or pair of headphones into pairing mode, then choose Scan
            Nearby to pair explicitly.
          </Text>
        </Stack>
      ) : (
        <Stack gapPx={8} style={{ layout: { width: pct(100) } }}>
          {devices.map((dev) => (
            <Row
              key={dev.id}
              id={`bluetooth-device-${dev.address.replaceAll(':', '').toLowerCase()}`}
              justify="between"
              align="center"
              gapPx={12}
              wrap
              style={{
                layout: { width: pct(100), padding: insets(12, 14) },
                material: new SolidMaterial(colorToken('surfaceSecondary')),
                border: { width: 1, color: colorToken('borderSubtle') },
                corners: corners(14),
              }}
            >
              <Stack gapPx={3} style={{ layout: { flexGrow: 1, minWidth: px(180) } }}>
                <Row align="center" gapPx={8} wrap>
                  <Text size={13} weight={600}>
                    {dev.alias || dev.name}
                  </Text>
                  <Row
                    style={{
                      layout: { padding: insets(2, 8) },
                      material: new SolidMaterial(
                        dev.connected ? rgba(48, 209, 88, 0.16) : rgba(255, 255, 255, 0.08),
                      ),
                      corners: corners(999, 'round'),
                    }}
                  >
                    <Text size={10.5} weight={600}>
                      {dev.connected
                        ? `${dev.activeProfile.toUpperCase()} · ${dev.negotiatedCodec.toUpperCase()}`
                        : dev.paired
                          ? 'Paired'
                          : 'Discovered'}
                    </Text>
                  </Row>
                </Row>
                <Text size={11} tone="muted" mono>
                  {`${dev.address} · Adapter ${dev.adapterId}${dev.reportedDelayMs !== null ? ` · Reported ${dev.reportedDelayMs} ms` : ' · Delay unknown'}${dev.batteryPct !== undefined ? ` · ${dev.batteryPct}%` : ''}`}
                </Text>
              </Stack>

              <Row align="center" gapPx={6} wrap>
                {!dev.paired && onPairDevice && (
                  <HausButton
                    size="sm"
                    variant="primary"
                    onPress={() => onPairDevice(dev.adapterId, dev.address)}
                  >
                    Pair
                  </HausButton>
                )}
                {dev.paired && !dev.connected && onConnectDevice && (
                  <HausButton
                    size="sm"
                    variant="primary"
                    onPress={() => onConnectDevice(dev.adapterId, dev.address)}
                  >
                    Connect
                  </HausButton>
                )}
                {dev.connected && onDisconnectDevice && (
                  <HausButton
                    size="sm"
                    variant="secondary"
                    onPress={() => onDisconnectDevice(dev.adapterId, dev.address)}
                  >
                    Disconnect
                  </HausButton>
                )}
                {dev.connected && onCalibrateDevice && (
                  <HausButton
                    size="sm"
                    variant="secondary"
                    onPress={() => onCalibrateDevice(dev.id)}
                  >
                    Calibrate
                  </HausButton>
                )}
                {dev.paired && onForgetDevice && (
                  <HausButton
                    size="sm"
                    variant="ghost"
                    onPress={() => onForgetDevice(dev.adapterId, dev.address)}
                  >
                    Forget
                  </HausButton>
                )}
              </Row>
            </Row>
          ))}
        </Stack>
      )}

      {receiver && (
        <Stack
          id="bluetooth-hub-receiver-card"
          gapPx={10}
          style={{
            layout: { width: pct(100), padding: insets(14, 16) },
            material: new SolidMaterial(colorToken('surfaceSecondary')),
            border: { width: 1, color: colorToken('borderSubtle') },
            corners: corners(16),
          }}
        >
          <Row justify="between" align="center" gapPx={10} wrap>
            <Stack gapPx={2} style={{ layout: { flexGrow: 1, minWidth: px(200) } }}>
              <Text size={13} weight={600}>
                Hub Bluetooth Receiver (A2DP Sink)
              </Text>
              <Text size={11.5} tone="muted">
                {receiver.connectedSourceName
                  ? `Receiving audio from ${receiver.connectedSourceName} into Haus speakers.`
                  : receiver.discoverable
                    ? 'Discoverable pairing window is open — select this Hub from your phone.'
                    : receiver.enabled
                      ? 'Ready for trusted devices. Discoverable mode stays off until you open a pairing window.'
                      : 'Disabled. Turn on to stream audio from any phone or laptop into your Haus rooms.'}
              </Text>
            </Stack>

            <Row align="center" gapPx={8} wrap>
              {onToggleReceiverEnabled && (
                <HausButton
                  id="bluetooth-receiver-toggle"
                  size="sm"
                  variant={receiver.enabled ? 'secondary' : 'primary'}
                  onPress={() => onToggleReceiverEnabled(!receiver.enabled)}
                >
                  {receiver.enabled ? 'Disable Receiver' : 'Enable Receiver'}
                </HausButton>
              )}
              {receiver.enabled && onOpenReceiverPairingWindow && (
                <HausButton
                  id="bluetooth-receiver-pair-window"
                  size="sm"
                  variant="primary"
                  onPress={onOpenReceiverPairingWindow}
                >
                  {receiver.discoverable ? 'Pairing Open…' : 'Pair Phone (60s)'}
                </HausButton>
              )}
            </Row>
          </Row>
        </Stack>
      )}
    </Stack>
  );
}

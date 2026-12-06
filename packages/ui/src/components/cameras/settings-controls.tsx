/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import type { ReactNode } from 'react';
import { corners, insets, pct, rgba } from '../../ir/geometry.js';
import { SolidMaterial } from '../../ir/materials.js';
import { HausSwitch, Select, Pressable, Row, Stack, Text } from '../../primitives/index.js';
export const surfaceCardStyle = {
  layout: { padding: insets(14) },
  material: new SolidMaterial(rgba(255, 255, 255, 0.06)),
  border: { width: 1, color: rgba(255, 255, 255, 0.1) },
  corners: corners(16),
} as const;

export const inkText = { typography: { color: rgba(255, 255, 255, 0.94) } } as const;
export const mutedText = { typography: { color: rgba(255, 255, 255, 0.64) } } as const;

export function CameraRecordingSettings({
  settingsLoaded,
  recordingEnabled,
  activityAssistEnabled,
  activityAssistMode,
  activityAssistSupported,
  activityAssistProcessor,
  activityAssistProcessors,
  activityAssistStatus,
  onChangeActivityProcessor,
  pending,
  onSetRecordingEnabled,
  onSetActivityAssist,
  children,
}: {
  readonly settingsLoaded: boolean;
  readonly recordingEnabled: boolean;
  readonly activityAssistEnabled: boolean;
  readonly activityAssistMode: 'objects' | 'motion';
  readonly activityAssistSupported: boolean;
  readonly activityAssistProcessor?: string;
  readonly activityAssistProcessors?: readonly {
    value: string;
    label: string;
    disabled?: boolean;
  }[];
  readonly activityAssistStatus?: string;
  readonly onChangeActivityProcessor?: (processor: string) => void;
  readonly pending: boolean;
  readonly onSetRecordingEnabled: (enabled: boolean) => void;
  readonly onSetActivityAssist: (enabled: boolean, mode: 'objects' | 'motion') => void;
  readonly children?: ReactNode;
}) {
  const pillChoice = (id: string, label: string, selected: boolean, onActivate: () => void) => (
    <Pressable
      key={id}
      id={id}
      disabled={pending || !settingsLoaded}
      ariaPressed={selected}
      onActivate={onActivate}
      style={{
        layout: {
          flexGrow: 1,
          padding: insets(8, 10),
          alignItems: 'center',
          justifyContent: 'center',
        },
        corners: corners(11),
        material: new SolidMaterial(
          selected ? rgba(255, 255, 255, 0.94) : rgba(255, 255, 255, 0.08),
        ),
        border: { width: 1, color: rgba(255, 255, 255, selected ? 0.94 : 0.12) },
        opacity: pending || !settingsLoaded ? 0.5 : 1,
      }}
    >
      <Text
        size={11.5}
        weight={600}
        style={{
          pointerEvents: 'none',
          typography: {
            size: 11.5,
            weight: 600,
            color: selected ? rgba(18, 18, 20, 1) : rgba(255, 255, 255, 0.92),
          },
        }}
      >
        {label}
      </Text>
    </Pressable>
  );

  return (
    <Stack gapPx={10} style={surfaceCardStyle}>
      <Text size={13} weight={600} style={inkText}>
        Viewing & recording
      </Text>
      <Row gapPx={8} style={{ layout: { width: pct(100) } }}>
        {pillChoice('camera-policy-stream', 'Stream only', !recordingEnabled, () =>
          onSetRecordingEnabled(false),
        )}
        {pillChoice('camera-policy-record', 'Stream & record', recordingEnabled, () =>
          onSetRecordingEnabled(true),
        )}
      </Row>
      <Text size={11} style={mutedText}>
        {!settingsLoaded
          ? 'Connect Haus Hub to configure camera recording settings.'
          : recordingEnabled
            ? 'Linked activity sensors save clips locally with pre-event footage.'
            : 'Watch live video without saving new clips. Existing recordings stay available.'}
      </Text>

      <Row justify="between" align="center" style={{ layout: { width: pct(100) } }}>
        <Text size={12.5} weight={500} style={inkText}>
          Activity assist
        </Text>
        <HausSwitch
          id="camera-activity-assist"
          aria-label="Activity assist"
          checked={activityAssistEnabled}
          disabled={pending || !settingsLoaded || !activityAssistSupported}
          onChange={(enabled) => onSetActivityAssist(enabled, activityAssistMode)}
        />
      </Row>
      {activityAssistEnabled && activityAssistSupported && (
        <Row gapPx={6} style={{ layout: { width: pct(100) } }}>
          {pillChoice('camera-activity-objects', 'Objects', activityAssistMode === 'objects', () =>
            onSetActivityAssist(true, 'objects'),
          )}
          {pillChoice('camera-activity-motion', 'Motion', activityAssistMode === 'motion', () =>
            onSetActivityAssist(true, 'motion'),
          )}
        </Row>
      )}
      {activityAssistSupported && onChangeActivityProcessor && activityAssistProcessors?.length && (
        <Stack gapPx={6}>
          <Text size={11} style={mutedText}>
            Process on
          </Text>
          <Select
            aria-label="Activity Assist processor"
            value={activityAssistProcessor ?? 'auto'}
            items={activityAssistProcessors}
            disabled={pending || !settingsLoaded}
            onChange={onChangeActivityProcessor}
          />
          <Text size={11} style={mutedText}>
            Choose a Hub per camera, or let Automatic distribute analysis by available capacity.
          </Text>
        </Stack>
      )}
      {activityAssistEnabled && activityAssistStatus && (
        <Text size={11} ariaLive="polite" style={mutedText}>
          {activityAssistStatus}
        </Text>
      )}
      {children}
    </Stack>
  );
}
export function CameraLightSettings({
  indicatorLight,
  nightVision,
  pending,
  onToggleIndicator,
  onToggleNightVision,
}: {
  readonly indicatorLight?: { readonly available: boolean; readonly value: boolean };
  readonly nightVision?: { readonly available: boolean; readonly value: boolean };
  readonly pending: boolean;
  readonly onToggleIndicator?: (value: boolean) => void;
  readonly onToggleNightVision?: (value: boolean) => void;
}) {
  return (
    <>
      {(indicatorLight || nightVision) && (
        <Stack gapPx={10} style={surfaceCardStyle}>
          <Text size={13} weight={600} style={inkText}>
            Camera lights
          </Text>
          {indicatorLight && onToggleIndicator && (
            <Row justify="between" align="center" style={{ layout: { width: pct(100) } }}>
              <Text size={12.5} style={inkText}>
                Status light
              </Text>
              <HausSwitch
                id="camera-indicator-switch"
                aria-label="Status light"
                checked={indicatorLight.value}
                disabled={pending || !indicatorLight.available}
                onChange={onToggleIndicator}
              />
            </Row>
          )}
          {nightVision && onToggleNightVision && (
            <Row justify="between" align="center" style={{ layout: { width: pct(100) } }}>
              <Text size={12.5} style={inkText}>
                Automatic night vision
              </Text>
              <HausSwitch
                id="camera-night-vision-switch"
                aria-label="Automatic night vision"
                checked={nightVision.value}
                disabled={pending || !nightVision.available}
                onChange={onToggleNightVision}
              />
            </Row>
          )}
        </Stack>
      )}
    </>
  );
}

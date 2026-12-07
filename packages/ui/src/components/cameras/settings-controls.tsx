/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import type { ReactNode } from 'react';
import type { ActivityPerformanceProfile, ActivityTargetKind } from '@haus/core/transport';
import { corners, insets, pct, rgba } from '../../ir/geometry.js';
import { SolidMaterial } from '../../ir/materials.js';
import { Button, Grid, HausSwitch, Row, Select, Stack, Text } from '../../primitives/index.js';

const ACTIVITY_TARGET_OPTIONS: readonly {
  readonly value: ActivityTargetKind;
  readonly label: string;
}[] = [
  { value: 'person', label: 'People' },
  { value: 'pet', label: 'Animals' },
  { value: 'vehicle', label: 'Vehicles' },
  { value: 'package', label: 'Packages' },
  { value: 'object', label: 'Other objects' },
  { value: 'motion', label: 'Motion' },
];

const ACTIVITY_PROFILE_OPTIONS: readonly {
  readonly value: ActivityPerformanceProfile;
  readonly label: string;
}[] = [
  { value: 'eco', label: 'Eco (Raspberry Pi)' },
  { value: 'balanced', label: 'Balanced' },
  { value: 'accurate', label: 'Accurate' },
];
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
  activityAssistTargets,
  activityAssistRecognizePeople,
  activityAssistProfile,
  onChangeActivityProcessor,
  onChangeActivityTargets,
  onChangeActivityRecognizePeople,
  onChangeActivityProfile,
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
  readonly activityAssistTargets?: readonly ActivityTargetKind[];
  readonly activityAssistRecognizePeople?: boolean;
  readonly activityAssistProfile?: ActivityPerformanceProfile;
  readonly onChangeActivityProcessor?: (processor: string) => void;
  readonly onChangeActivityTargets?: (targets: ActivityTargetKind[]) => void;
  readonly onChangeActivityRecognizePeople?: (enabled: boolean) => void;
  readonly onChangeActivityProfile?: (profile: ActivityPerformanceProfile) => void;
  readonly pending: boolean;
  readonly onSetRecordingEnabled: (enabled: boolean) => void;
  readonly onSetActivityAssist: (enabled: boolean, mode: 'objects' | 'motion') => void;
  readonly children?: ReactNode;
}) {
  const controlsDisabled = pending || !settingsLoaded;
  const activeTargets: readonly ActivityTargetKind[] =
    activityAssistTargets && activityAssistTargets.length > 0
      ? activityAssistTargets
      : ['person', 'pet', 'vehicle', 'package'];
  const toggleTarget = (kind: ActivityTargetKind) => {
    if (!onChangeActivityTargets) return;
    const exists = activeTargets.includes(kind);
    if (exists && activeTargets.length <= 1) return;
    const next = exists
      ? activeTargets.filter((item) => item !== kind)
      : [...activeTargets, kind];
    onChangeActivityTargets(next);
  };
  const choiceButton = (id: string, label: string, selected: boolean, onPress: () => void) => (
    <Button
      key={id}
      id={id}
      fullWidth
      variant={selected ? 'filled' : 'plain'}
      aria-pressed={selected}
      disabled={controlsDisabled}
      onPress={onPress}
    >
      {label}
    </Button>
  );

  return (
    <Stack gapPx={10} style={surfaceCardStyle}>
      <Text size={13} weight={600} style={inkText}>
        Viewing & recording
      </Text>
      <Grid columns={2} gapPx={8}>
        {choiceButton('camera-policy-stream', 'Stream only', !recordingEnabled, () => {
          if (recordingEnabled) onSetRecordingEnabled(false);
        })}
        {choiceButton('camera-policy-record', 'Stream & Record', recordingEnabled, () => {
          if (!recordingEnabled) onSetRecordingEnabled(true);
        })}
      </Grid>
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
          disabled={controlsDisabled || !activityAssistSupported}
          onChange={(enabled) => onSetActivityAssist(enabled, activityAssistMode)}
        />
      </Row>
      {activityAssistEnabled && activityAssistSupported && (
        <Grid columns={2} gapPx={8}>
          {choiceButton(
            'camera-activity-objects',
            'Objects',
            activityAssistMode === 'objects',
            () => {
              if (activityAssistMode !== 'objects') onSetActivityAssist(true, 'objects');
            },
          )}
          {choiceButton('camera-activity-motion', 'Motion', activityAssistMode === 'motion', () => {
            if (activityAssistMode !== 'motion') onSetActivityAssist(true, 'motion');
          })}
        </Grid>
      )}
      {activityAssistEnabled &&
        activityAssistSupported &&
        activityAssistMode === 'objects' &&
        onChangeActivityTargets && (
          <Stack gapPx={6}>
            <Text size={11} style={mutedText}>
              Detect categories
            </Text>
            <Grid columns={2} gapPx={6}>
              {ACTIVITY_TARGET_OPTIONS.map((option) =>
                choiceButton(
                  `camera-activity-target-${option.value}`,
                  option.label,
                  activeTargets.includes(option.value),
                  () => toggleTarget(option.value),
                ),
              )}
            </Grid>
          </Stack>
        )}
      {activityAssistEnabled &&
        activityAssistSupported &&
        activityAssistMode === 'objects' &&
        onChangeActivityRecognizePeople && (
          <Row justify="between" align="center" style={{ layout: { width: pct(100) } }}>
            <Text size={12} style={inkText}>
              Recognize known people
            </Text>
            <HausSwitch
              id="camera-activity-recognize-people"
              aria-label="Recognize known people"
              checked={activityAssistRecognizePeople !== false}
              disabled={controlsDisabled}
              onChange={onChangeActivityRecognizePeople}
            />
          </Row>
        )}
      {activityAssistEnabled && activityAssistSupported && onChangeActivityProfile && (
        <Stack gapPx={6}>
          <Text size={11} style={mutedText}>
            Performance profile
          </Text>
          <Select<ActivityPerformanceProfile>
            id="camera-activity-profile"
            aria-label="Activity Assist performance profile"
            value={activityAssistProfile ?? 'balanced'}
            items={ACTIVITY_PROFILE_OPTIONS}
            disabled={controlsDisabled}
            onChange={onChangeActivityProfile}
          />
        </Stack>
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

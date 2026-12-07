/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import {
  resolveDeviceChannelCapability,
  type DeviceAudioProfile,
  type DeviceChannelMode,
  type PhysicalMediaDevice,
  type SpeakerRole,
} from '@haus/core/media';
import { useEffect, useRef, useState } from 'react';
import { colorToken, corners, insets, pct, px, rgba } from '../../ir/geometry.js';
import { SolidMaterial } from '../../ir/materials.js';
import { HausButton, Pressable, Row, Select, Stack, Text } from '../../primitives/index.js';
import { SurroundStage3d } from './stage-3d/index.js';

export const STAGE_ROLE_COORDS: Readonly<
  Record<SpeakerRole, { xPct: number; yPct: number; label: string }>
> = {
  FL: { xPct: 18, yPct: 14, label: 'Front L' },
  FC: { xPct: 50, yPct: 10, label: 'Center' },
  FR: { xPct: 82, yPct: 14, label: 'Front R' },
  LFE: { xPct: 68, yPct: 22, label: 'Subwoofer' },
  TFL: { xPct: 28, yPct: 34, label: 'Top Front L' },
  TFR: { xPct: 72, yPct: 34, label: 'Top Front R' },
  SL: { xPct: 12, yPct: 56, label: 'Surround L' },
  SR: { xPct: 88, yPct: 56, label: 'Surround R' },
  TRL: { xPct: 28, yPct: 70, label: 'Top Rear L' },
  TRR: { xPct: 72, yPct: 70, label: 'Top Rear R' },
  BL: { xPct: 24, yPct: 86, label: 'Back L' },
  BR: { xPct: 76, yPct: 86, label: 'Back R' },
  MONO: { xPct: 50, yPct: 16, label: 'Mono' },
};

export interface SurroundStageEditorProps {
  readonly activeRoles: readonly SpeakerRole[];
  readonly speakerDevices: readonly PhysicalMediaDevice[];
  readonly deviceProfiles?: Readonly<Record<string, DeviceAudioProfile>>;
  readonly selectedRole: SpeakerRole;
  readonly roleAssignments: Readonly<Record<string, string>>;
  readonly onSelectRole: (role: SpeakerRole) => void;
  readonly onAssignSpeaker: (role: SpeakerRole, deviceId: string) => void;
  readonly onTestChannelTone?: (deviceId: string, role: SpeakerRole) => void;
  readonly onSaveDeviceProfile?: (profile: DeviceAudioProfile) => void;
}

/**
 * Interactive 3D room speaker stage & accessible channel-role assignment panel
 * working across Electron DOM, GPUIX Metal/WGPU/DX11, and React Native.
 * Supports instant per-speaker sound checks, sequential all-speaker sweeps,
 * and Hub-persisted mono / stereo / multichannel device configuration.
 */
export function SurroundStageEditor({
  activeRoles,
  speakerDevices,
  deviceProfiles,
  selectedRole,
  roleAssignments,
  onSelectRole,
  onAssignSpeaker,
  onTestChannelTone,
  onSaveDeviceProfile,
}: SurroundStageEditorProps) {
  const [pulseState, setPulseState] = useState<{
    readonly role: SpeakerRole | null;
    readonly token: number;
  }>({ role: null, token: 0 });
  const [sweeping, setSweeping] = useState(false);
  const sweepTimersRef = useRef<Array<ReturnType<typeof setTimeout>>>([]);

  useEffect(() => {
    return () => {
      for (const t of sweepTimersRef.current) clearTimeout(t);
      sweepTimersRef.current = [];
    };
  }, []);

  const triggerTest = (deviceId: string, role: SpeakerRole) => {
    setPulseState((prev) => ({ role, token: prev.token + 1 }));
    onTestChannelTone?.(deviceId, role);
  };

  const assignedRoles = activeRoles.filter((r) => Boolean(roleAssignments[r]));

  const runSequentialSweep = () => {
    if (!onTestChannelTone || assignedRoles.length === 0) return;
    for (const t of sweepTimersRef.current) clearTimeout(t);
    sweepTimersRef.current = [];
    setSweeping(true);
    assignedRoles.forEach((role, idx) => {
      const timer = setTimeout(() => {
        const devId = roleAssignments[role];
        onSelectRole(role);
        if (devId) triggerTest(devId, role);
        if (idx === assignedRoles.length - 1) {
          const doneTimer = setTimeout(() => setSweeping(false), 950);
          sweepTimersRef.current.push(doneTimer);
        }
      }, idx * 850);
      sweepTimersRef.current.push(timer);
    });
  };

  const selectedDeviceId = roleAssignments[selectedRole];
  const selectedDevice = selectedDeviceId
    ? speakerDevices.find((d) => d.id === selectedDeviceId)
    : undefined;
  const selectedProfile = selectedDeviceId ? deviceProfiles?.[selectedDeviceId] : undefined;
  const selectedCap = selectedDevice
    ? resolveDeviceChannelCapability(selectedDevice, selectedProfile)
    : undefined;

  return (
    <Stack gapPx={12} style={{ layout: { width: pct(100) } }}>
      <SurroundStage3d
        activeRoles={activeRoles}
        speakerDevices={speakerDevices}
        deviceProfiles={deviceProfiles}
        selectedRole={selectedRole}
        roleAssignments={roleAssignments}
        pulseRole={pulseState.role}
        pulseToken={pulseState.token}
        onSelectRole={onSelectRole}
        {...(onTestChannelTone ? { onTestSpeaker: triggerTest } : {})}
      />

      {/* Accessible channel role selector strip + instant Test All button */}
      <Row justify="between" align="center" gapPx={8} wrap style={{ layout: { width: pct(100) } }}>
        <Row role="group" ariaLabel="Room speaker channels" gapPx={6} wrap>
          {activeRoles.map((role) => {
            const pos = STAGE_ROLE_COORDS[role];
            const assignedId = roleAssignments[role];
            const assignedDev = speakerDevices.find((d) => d.id === assignedId);
            const isSelected = selectedRole === role;
            return (
              <Row key={role} align="center" gapPx={3}>
                <Pressable
                  id={`stage-role-${role}`}
                  ariaLabel={`${pos.label}: ${assignedDev?.name ?? 'Unassigned'}`}
                  ariaPressed={isSelected}
                  onActivate={() => onSelectRole(role)}
                  style={{
                    layout: {
                      padding: insets(5, 10),
                      alignItems: 'center',
                      gap: px(4),
                    },
                    corners: corners(10),
                    material: new SolidMaterial(
                      isSelected
                        ? colorToken('selectionHighlight')
                        : assignedId
                          ? rgba(48, 209, 88, 0.16)
                          : colorToken('surfaceSecondary'),
                    ),
                    border: {
                      width: 1,
                      color: isSelected
                        ? colorToken('accent')
                        : assignedId
                          ? rgba(48, 209, 88, 0.42)
                          : colorToken('border'),
                    },
                  }}
                >
                  <Text size={10.5} weight={600}>
                    {role}
                  </Text>
                </Pressable>
                {assignedId && onTestChannelTone && (
                  <Pressable
                    id={`stage-role-ping-${role}`}
                    ariaLabel={`Play test sound on ${pos.label}`}
                    onActivate={() => {
                      onSelectRole(role);
                      triggerTest(assignedId, role);
                    }}
                    style={{
                      layout: { padding: insets(5, 7) },
                      corners: corners(8),
                      material: new SolidMaterial(colorToken('surfaceSecondary')),
                      border: { width: 1, color: colorToken('borderSubtle') },
                    }}
                  >
                    <Text size={9.5} tone="muted">
                      Test
                    </Text>
                  </Pressable>
                )}
              </Row>
            );
          })}
        </Row>

        {assignedRoles.length > 1 && onTestChannelTone && (
          <HausButton
            id="stage-test-all-speakers"
            size="sm"
            variant="plain"
            disabled={sweeping}
            onPress={runSequentialSweep}
          >
            {sweeping ? 'Testing speakers…' : 'Test all speakers'}
          </HausButton>
        )}
      </Row>

      <Stack
        gapPx={8}
        style={{
          layout: { width: pct(100), padding: insets(12) },
          material: new SolidMaterial(colorToken('surfaceSecondary')),
          border: { width: 1, color: colorToken('borderSubtle') },
          corners: corners(14),
        }}
      >
        <Row justify="between" align="center" style={{ layout: { width: pct(100) } }}>
          <Text size={12.5} weight={600}>
            {`Assign speaker for ${STAGE_ROLE_COORDS[selectedRole].label} (${selectedRole})`}
          </Text>
          {selectedDeviceId && onTestChannelTone && (
            <HausButton
              id={`test-tone-${selectedRole}`}
              size="sm"
              variant="plain"
              onPress={() => triggerTest(selectedDeviceId, selectedRole)}
            >
              Play safe test tone
            </HausButton>
          )}
        </Row>
        <Select
          id={`assign-speaker-${selectedRole}`}
          aria-label={`Speaker for ${STAGE_ROLE_COORDS[selectedRole].label}`}
          value={selectedDeviceId ?? ''}
          items={[
            { value: '', label: '— Choose speaker or Hub output —' },
            ...speakerDevices.map((d) => {
              const cap = resolveDeviceChannelCapability(d, deviceProfiles?.[d.id]);
              const tag =
                cap.effectiveMode === 'mono'
                  ? 'Mono'
                  : cap.effectiveMode === 'multichannel'
                    ? `${cap.effectiveChannels}ch`
                    : 'Stereo';
              return {
                value: d.id,
                label: `${d.name}${d.roomName ? ` (${d.roomName})` : ''} · ${tag}`,
              };
            }),
          ]}
          onChange={(devId) => onAssignSpeaker(selectedRole, devId)}
        />

        {selectedDevice && selectedCap && (
          <Row
            justify="between"
            align="center"
            gapPx={10}
            wrap
            style={{ layout: { width: pct(100) } }}
          >
            <Stack gapPx={1} style={{ layout: { flexGrow: 1, minWidth: px(160) } }}>
              <Text size={11} weight={600}>
                {`Channel mode: ${selectedCap.effectiveMode === 'mono' ? 'Mono (1 ch)' : selectedCap.effectiveMode === 'multichannel' ? `Multichannel (${selectedCap.effectiveChannels} ch)` : 'Stereo (2 ch)'}`}
              </Text>
              <Text size={10.5} tone="muted">
                {selectedCap.reason}
              </Text>
            </Stack>
            {onSaveDeviceProfile && (
              <Select
                id={`stage-channel-mode-${selectedDevice.id}`}
                aria-label={`Channel configuration for ${selectedDevice.name}`}
                value={selectedProfile?.channelMode ?? 'auto'}
                items={[
                  {
                    value: 'auto',
                    label: `Automatic (${selectedCap.inferredDefaultMode === 'mono' ? 'Mono' : selectedCap.inferredDefaultMode === 'multichannel' ? `${selectedCap.inferredDefaultChannels}ch` : 'Stereo'})`,
                  },
                  { value: 'mono', label: 'Mono (1 ch)' },
                  { value: 'stereo', label: 'Stereo (2 ch)' },
                  { value: 'multichannel', label: 'Multichannel (4+ ch)' },
                ]}
                onChange={(mode) =>
                  onSaveDeviceProfile({
                    ...(selectedProfile ?? { deviceId: selectedDevice.id }),
                    deviceId: selectedDevice.id,
                    channelMode: mode as DeviceChannelMode,
                    ...(mode === 'mono'
                      ? { channelCount: 1 }
                      : mode === 'stereo'
                        ? { channelCount: 2 }
                        : mode === 'multichannel'
                          ? { channelCount: Math.max(4, selectedCap.effectiveChannels) }
                          : {}),
                    updatedAt: Date.now(),
                  })
                }
              />
            )}
          </Row>
        )}
      </Stack>
    </Stack>
  );
}

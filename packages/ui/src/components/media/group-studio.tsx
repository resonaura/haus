/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { useMemo, useState } from 'react';
import {
  CHANNEL_LAYOUT_ROLES,
  classifyGroupSyncQuality,
  resolveDeviceChannelCapability,
  type ChannelLayoutId,
  type DeviceAudioProfile,
  type MediaGroupMember,
  type MediaGroupMode,
  type PhysicalMediaDevice,
  type SavedMediaGroup,
  type SpeakerRole,
} from '@haus/core/media';
import { colorToken, corners, insets, pct, px, rgba } from '../../ir/geometry.js';
import { SolidMaterial } from '../../ir/materials.js';
import {
  Grid,
  HausButton,
  HausSlider,
  HausSwitch,
  Pressable,
  Row,
  Select,
  Stack,
  Text,
  TextInput,
} from '../../primitives/index.js';
import { UiIcon } from '../icon.js';
import { SurroundStageEditor } from './stage-visualizer.js';

const SURROUND_LAYOUT_OPTIONS: ReadonlyArray<{
  value: Exclude<ChannelLayoutId, 'custom'>;
  label: string;
}> = [
  { value: '2.1', label: '2.1 Stereo + Subwoofer' },
  { value: '3.1', label: '3.1 Front Stage + Sub' },
  { value: '4.0', label: '4.0 Quadraphonic' },
  { value: '5.1', label: '5.1 Home Theater' },
  { value: '7.1', label: '7.1 Surround' },
  { value: '5.1.2', label: '5.1.2 Spatial + Overhead' },
  { value: '5.1.4', label: '5.1.4 Spatial Quad Height' },
  { value: '7.1.2', label: '7.1.2 Spatial Cinema' },
  { value: '7.1.4', label: '7.1.4 Reference Spatial' },
];

export interface AudioGroupStudioProps {
  readonly devices: readonly PhysicalMediaDevice[];
  readonly deviceProfiles?: Readonly<Record<string, DeviceAudioProfile>>;
  readonly initialGroup?: SavedMediaGroup;
  readonly calibratedDeviceIds?: ReadonlySet<string>;
  readonly onTestChannelTone?: (deviceId: string, role: SpeakerRole) => void;
  readonly onSaveDeviceProfile?: (profile: DeviceAudioProfile) => void;
  readonly onSaveGroup: (group: SavedMediaGroup) => void;
  readonly onCancel?: () => void;
}

export function AudioGroupStudio({
  devices,
  deviceProfiles,
  initialGroup,
  calibratedDeviceIds,
  onTestChannelTone,
  onSaveDeviceProfile,
  onSaveGroup,
  onCancel,
}: AudioGroupStudioProps) {
  const [name, setName] = useState(initialGroup?.name ?? 'Living Room Cinema');
  const [mode, setMode] = useState<MediaGroupMode>(initialGroup?.mode ?? 'duplicate');
  const [layout, setLayout] = useState<Exclude<ChannelLayoutId, 'custom'>>(
    initialGroup?.layout && initialGroup.layout !== 'custom' ? initialGroup.layout : '5.1',
  );
  const [exposeVirtualOsDevice, setExposeVirtualOsDevice] = useState(
    Boolean(initialGroup?.exposeVirtualOsDevice),
  );
  const [selectedRole, setSelectedRole] = useState<SpeakerRole>('FL');

  const [roleAssignments, setRoleAssignments] = useState<Record<string, string>>(() => {
    const map: Record<string, string> = {};
    for (const m of initialGroup?.members ?? []) {
      for (const r of m.assignedRoles) map[r] = m.physicalDeviceId;
    }
    return map;
  });

  const [duplicateIds, setDuplicateIds] = useState<string[]>(() =>
    initialGroup ? initialGroup.members.map((m) => m.physicalDeviceId) : [],
  );
  const speakerDevices = useMemo(() => {
    const assignedIds = new Set<string>([...duplicateIds, ...Object.values(roleAssignments)]);
    return devices.filter((d) => d.supportsSpeaker && (d.available || assignedIds.has(d.id)));
  }, [devices, duplicateIds, roleAssignments]);
  const [memberTrimDb, setMemberTrimDb] = useState<Record<string, number>>({});
  const [memberDelayMs, setMemberDelayMs] = useState<Record<string, number>>({});

  const activeRoles: readonly SpeakerRole[] = useMemo(() => {
    if (mode === 'stereo-pair') return ['FL', 'FR'];
    if (mode === 'surround') return CHANNEL_LAYOUT_ROLES[layout];
    return ['FL', 'FR'];
  }, [layout, mode]);

  const builtMembers: readonly MediaGroupMember[] = useMemo(() => {
    if (mode === 'duplicate' || mode === 'custom-matrix') {
      return duplicateIds.map((id) => ({
        physicalDeviceId: id,
        assignedRoles: ['FL', 'FR'],
        volumeTrimDb: memberTrimDb[id] ?? 0,
        delayOffsetMs: memberDelayMs[id] ?? 0,
        muted: false,
      }));
    }
    const groupedByDevice = new Map<string, SpeakerRole[]>();
    for (const role of activeRoles) {
      const devId = roleAssignments[role];
      if (!devId) continue;
      groupedByDevice.set(devId, [...(groupedByDevice.get(devId) ?? []), role]);
    }
    return [...groupedByDevice.entries()].map(([devId, roles]) => ({
      physicalDeviceId: devId,
      assignedRoles: roles,
      volumeTrimDb: memberTrimDb[devId] ?? 0,
      delayOffsetMs: memberDelayMs[devId] ?? 0,
      muted: false,
      ...(roles.includes('LFE') ? { crossoverHz: 80 } : {}),
    }));
  }, [activeRoles, duplicateIds, memberDelayMs, memberTrimDb, mode, roleAssignments]);

  const syncQuality = useMemo(() => {
    const byId = new Map(speakerDevices.map((d) => [d.id, d]));
    const endpoints = builtMembers.map((m) => {
      const dev = byId.get(m.physicalDeviceId);
      return {
        protocol: dev?.preferredProtocol ?? ('haus-native' as const),
        calibrated: Boolean(calibratedDeviceIds?.has(m.physicalDeviceId) || m.delayOffsetMs > 0),
      };
    });
    return classifyGroupSyncQuality(endpoints);
  }, [builtMembers, calibratedDeviceIds, speakerDevices]);

  const canSave = name.trim().length > 0 && builtMembers.length > 0;

  return (
    <Stack id="audio-group-studio" gapPx={14} style={{ layout: { width: pct(100) } }}>
      <Stack gapPx={4}>
        <Text size={10} weight={600} tone="muted">
          SPEAKER GROUP & SPATIAL STUDIO
        </Text>
        <Text size={18} weight={600}>
          Combine any speakers into one system
        </Text>
      </Stack>

      <TextInput
        id="group-studio-name"
        ariaLabel="Group name"
        placeholder="e.g. Whole Home, Studio Pair, Living Room Theater"
        value={name}
        onChange={setName}
      />

      <Grid columns={4} gapPx={8}>
        {(
          [
            { id: 'duplicate', label: 'Play together', desc: 'Multiroom sync' },
            { id: 'stereo-pair', label: 'Stereo pair', desc: 'Dedicated L & R' },
            { id: 'surround', label: 'Surround sound', desc: '2.1 up to 7.1.4' },
            { id: 'custom-matrix', label: 'Custom matrix', desc: 'Pro trim & delay' },
          ] as const
        ).map((option) => {
          const active = mode === option.id;
          return (
            <Pressable
              key={option.id}
              id={`group-mode-${option.id}`}
              ariaPressed={active}
              onActivate={() => {
                setMode(option.id);
                if (option.id === 'stereo-pair') setSelectedRole('FL');
              }}
              style={{
                layout: { padding: insets(10), direction: 'column', gap: px(3) },
                material: new SolidMaterial(
                  active ? rgba(10, 132, 255, 0.16) : colorToken('surfaceSecondary'),
                ),
                border: {
                  width: 1,
                  color: active ? rgba(10, 132, 255, 0.45) : colorToken('borderSubtle'),
                },
                corners: corners(12),
              }}
            >
              <Text size={12.5} weight={600}>
                {option.label}
              </Text>
              <Text size={10.5} tone="muted">
                {option.desc}
              </Text>
            </Pressable>
          );
        })}
      </Grid>

      {mode === 'surround' && (
        <Select
          id="group-surround-layout"
          aria-label="Surround channel layout"
          value={layout}
          items={SURROUND_LAYOUT_OPTIONS}
          onChange={(val) => setLayout(val as Exclude<ChannelLayoutId, 'custom'>)}
        />
      )}

      {mode === 'stereo-pair' || mode === 'surround' ? (
        <SurroundStageEditor
          activeRoles={activeRoles}
          speakerDevices={speakerDevices}
          deviceProfiles={deviceProfiles}
          selectedRole={selectedRole}
          roleAssignments={roleAssignments}
          onSelectRole={setSelectedRole}
          onAssignSpeaker={(role, devId) =>
            setRoleAssignments((prev) => ({ ...prev, [role]: devId }))
          }
          {...(onTestChannelTone ? { onTestChannelTone } : {})}
          {...(onSaveDeviceProfile ? { onSaveDeviceProfile } : {})}
        />
      ) : (
        <Stack gapPx={10} style={{ layout: { width: pct(100) } }}>
          <Text size={11} weight={600} tone="muted">
            SPEAKERS IN THIS GROUP
          </Text>
          {speakerDevices.map((dev) => {
            const included = duplicateIds.includes(dev.id);
            const cap = resolveDeviceChannelCapability(dev, deviceProfiles?.[dev.id]);
            const modeTag =
              cap.effectiveMode === 'mono'
                ? 'Mono'
                : cap.effectiveMode === 'multichannel'
                  ? `${cap.effectiveChannels}ch`
                  : 'Stereo';
            return (
              <Stack
                key={dev.id}
                gapPx={6}
                style={{
                  layout: { width: pct(100), padding: insets(8, 12) },
                  material: new SolidMaterial(colorToken('surfaceSecondary')),
                  corners: corners(12),
                }}
              >
                <Row justify="between" align="center" style={{ layout: { width: pct(100) } }}>
                  <Text size={12.5} weight={500}>
                    {`${dev.name}${dev.roomName ? ` · ${dev.roomName}` : ''} · ${modeTag}`}
                  </Text>
                  <Row align="center" gapPx={8}>
                    {onTestChannelTone && (
                      <HausButton
                        id={`dup-test-${dev.id}`}
                        size="sm"
                        variant="plain"
                        onPress={() => onTestChannelTone(dev.id, 'MONO')}
                      >
                        Test
                      </HausButton>
                    )}
                    <HausSwitch
                      id={`dup-member-${dev.id}`}
                      aria-label={`Include ${dev.name}`}
                      checked={included}
                      onChange={(next) =>
                        setDuplicateIds((cur) =>
                          next ? [...new Set([...cur, dev.id])] : cur.filter((id) => id !== dev.id),
                        )
                      }
                    />
                  </Row>
                </Row>
                {included && mode === 'custom-matrix' && (
                  <Grid columns={2} gapPx={10}>
                    <HausSlider
                      id={`trim-${dev.id}`}
                      label="Gain trim"
                      valueLabel={`${memberTrimDb[dev.id] ?? 0} dB`}
                      value={memberTrimDb[dev.id] ?? 0}
                      min={-12}
                      max={6}
                      step={1}
                      size="sm"
                      onChangeEnd={(v) => setMemberTrimDb((p) => ({ ...p, [dev.id]: v }))}
                    />
                    <HausSlider
                      id={`delay-${dev.id}`}
                      label="Delay offset"
                      valueLabel={`${memberDelayMs[dev.id] ?? 0} ms`}
                      value={memberDelayMs[dev.id] ?? 0}
                      min={0}
                      max={500}
                      step={5}
                      size="sm"
                      onChangeEnd={(v) => setMemberDelayMs((p) => ({ ...p, [dev.id]: v }))}
                    />
                  </Grid>
                )}
              </Stack>
            );
          })}
        </Stack>
      )}

      {builtMembers.length > 0 && (
        <Row
          justify="between"
          align="center"
          style={{
            layout: { width: pct(100), padding: insets(10, 12) },
            material: new SolidMaterial(colorToken('surfaceSecondary')),
            corners: corners(12),
          }}
        >
          <Stack gapPx={2}>
            <Row align="center" gapPx={6}>
              <UiIcon name="clock-3" size={14} />
              <Text size={12} weight={600}>
                {syncQuality.label}
              </Text>
            </Row>
            <Text size={11} tone="muted">
              {syncQuality.explanation}
            </Text>
          </Stack>
          <Text size={11} mono tone="muted">
            ±{syncQuality.estimatedMaxSkewMs.toFixed(1)} ms
          </Text>
        </Row>
      )}

      <Row
        justify="between"
        align="center"
        style={{
          layout: { width: pct(100), padding: insets(10, 12) },
          material: new SolidMaterial(colorToken('surfaceSecondary')),
          corners: corners(12),
        }}
      >
        <Stack gapPx={2}>
          <Text size={12.5} weight={500}>
            Show as system audio output ({name.trim() || 'Group'} Haus)
          </Text>
          <Text size={11} tone="muted">
            Selectable directly in macOS, Windows, and Linux sound settings
          </Text>
        </Stack>
        <HausSwitch
          id="group-expose-virtual-os"
          aria-label="Show as system audio output"
          checked={exposeVirtualOsDevice}
          onChange={setExposeVirtualOsDevice}
        />
      </Row>

      <Row justify="end" gapPx={8} style={{ layout: { width: pct(100) } }}>
        {onCancel && (
          <HausButton id="group-studio-cancel" variant="plain" size="sm" onPress={onCancel}>
            Cancel
          </HausButton>
        )}
        <HausButton
          id="group-studio-save"
          variant="filled"
          size="sm"
          disabled={!canSave}
          onPress={() =>
            onSaveGroup({
              id:
                initialGroup?.id ??
                `group-${name
                  .trim()
                  .toLowerCase()
                  .replace(/[^a-z0-9]+/g, '-')}-${Date.now()}`,
              name: name.trim(),
              mode,
              layout: mode === 'surround' ? layout : '2.0',
              masterVolumePct: initialGroup?.masterVolumePct ?? 50,
              balance: 0,
              exposeVirtualOsDevice,
              ...(exposeVirtualOsDevice ? { virtualDeviceName: `${name.trim()} Haus` } : {}),
              members: builtMembers,
              updatedAt: Date.now(),
            })
          }
        >
          Save group
        </HausButton>
      </Row>
    </Stack>
  );
}

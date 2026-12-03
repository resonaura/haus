/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type { PhysicalMediaDevice, SpeakerRole } from '@haus/core/media';
import { colorToken, corners, insets, pct, px, rgba } from '../../ir/geometry.js';
import { SolidMaterial } from '../../ir/materials.js';
import {
  Box,
  HausButton,
  Pressable,
  Row,
  SelectInput,
  Stack,
  Text,
} from '../../primitives/index.js';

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
  readonly selectedRole: SpeakerRole;
  readonly roleAssignments: Readonly<Record<string, string>>;
  readonly onSelectRole: (role: SpeakerRole) => void;
  readonly onAssignSpeaker: (role: SpeakerRole, deviceId: string) => void;
  readonly onTestChannelTone?: (deviceId: string, role: SpeakerRole) => void;
}

/**
 * Interactive room speaker stage & accessible channel-role assignment panel
 * working across Electron DOM, GPUIX Metal/WGPU/DX11, and React Native.
 */
export function SurroundStageEditor({
  activeRoles,
  speakerDevices,
  selectedRole,
  roleAssignments,
  onSelectRole,
  onAssignSpeaker,
  onTestChannelTone,
}: SurroundStageEditorProps) {
  return (
    <Stack gapPx={12} style={{ layout: { width: pct(100) } }}>
      <Box
        role="group"
        ariaLabel="Room speaker placement map"
        style={{
          layout: {
            position: 'relative',
            width: pct(100),
            height: px(220),
            overflow: 'hidden',
          },
          material: new SolidMaterial(colorToken('surfaceSecondary')),
          border: { width: 1, color: colorToken('borderSubtle') },
          corners: corners(18),
        }}
      >
        <Box
          ariaHidden
          style={{
            layout: {
              position: 'absolute',
              inset: { left: pct(44), top: pct(44) },
              width: px(42),
              height: px(42),
              alignItems: 'center',
              justifyContent: 'center',
            },
            corners: corners(999, 'round'),
            material: new SolidMaterial(colorToken('surface')),
            border: { width: 1, color: colorToken('border') },
          }}
        >
          <Text size={9.5} tone="muted">
            YOU
          </Text>
        </Box>

        {activeRoles.map((role) => {
          const pos = STAGE_ROLE_COORDS[role];
          const assignedId = roleAssignments[role];
          const assignedName = speakerDevices.find((d) => d.id === assignedId)?.name;
          const isSelected = selectedRole === role;
          return (
            <Pressable
              key={role}
              id={`stage-role-${role}`}
              ariaLabel={`${pos.label}: ${assignedName ?? 'Unassigned'}`}
              ariaPressed={isSelected}
              onActivate={() => onSelectRole(role)}
              style={{
                layout: {
                  position: 'absolute',
                  inset: {
                    left: pct(Math.max(4, Math.min(82, pos.xPct - 7))),
                    top: pct(Math.max(5, Math.min(82, pos.yPct - 6))),
                  },
                  padding: insets(5, 8),
                  alignItems: 'center',
                },
                corners: corners(10),
                material: new SolidMaterial(
                  isSelected
                    ? rgba(10, 132, 255, 0.28)
                    : assignedId
                      ? rgba(48, 209, 88, 0.18)
                      : colorToken('surface'),
                ),
                border: {
                  width: 1,
                  color: isSelected
                    ? rgba(10, 132, 255, 0.7)
                    : assignedId
                      ? rgba(48, 209, 88, 0.45)
                      : colorToken('border'),
                },
              }}
            >
              <Text size={10} weight={600}>
                {role}
              </Text>
            </Pressable>
          );
        })}
      </Box>

      <Stack
        gapPx={8}
        style={{
          layout: { width: pct(100), padding: insets(12) },
          material: new SolidMaterial(colorToken('surfaceSecondary')),
          corners: corners(14),
        }}
      >
        <Row justify="between" align="center" style={{ layout: { width: pct(100) } }}>
          <Text size={12.5} weight={600}>
            Assign speaker for {STAGE_ROLE_COORDS[selectedRole].label} ({selectedRole})
          </Text>
          {roleAssignments[selectedRole] && onTestChannelTone && (
            <HausButton
              id={`test-tone-${selectedRole}`}
              size="sm"
              variant="outline"
              onPress={() => onTestChannelTone(roleAssignments[selectedRole]!, selectedRole)}
            >
              Play safe test tone
            </HausButton>
          )}
        </Row>
        <SelectInput
          id={`assign-speaker-${selectedRole}`}
          ariaLabel={`Speaker for ${STAGE_ROLE_COORDS[selectedRole].label}`}
          value={roleAssignments[selectedRole] ?? ''}
          options={[
            { value: '', label: '— Choose speaker or Hub output —' },
            ...speakerDevices.map((d) => ({
              value: d.id,
              label: `${d.name}${d.roomName ? ` (${d.roomName})` : ''}`,
            })),
          ]}
          onChange={(devId) => onAssignSpeaker(selectedRole, devId)}
        />
      </Stack>
    </Stack>
  );
}

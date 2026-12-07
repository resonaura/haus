/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import {
  DEFAULT_HUB_RECEIVER_CODECS,
  resolveReceiverPhysicalOutputs,
  type ChannelLayoutId,
  type DeviceChannelMode,
  type HubMediaReceiverConfig,
  type HubPhysicalOutputSlot,
  type MediaCodecId,
  type SpeakerRole,
} from '@haus/core/media';
import { colorToken, corners, insets, pct, px } from '../../ir/geometry.js';
import { SolidMaterial } from '../../ir/materials.js';
import {
  HausButton,
  HausSlider,
  HausSwitch,
  Row,
  Select,
  Stack,
  Text,
} from '../../primitives/index.js';

export interface HubPhysicalAudioDeviceChoice {
  readonly id: string;
  readonly label: string;
  readonly isDefault?: boolean;
  readonly maxChannels?: number;
}

const ROLE_PRESETS: ReadonlyArray<{
  readonly value: string;
  readonly label: string;
  readonly roles: readonly SpeakerRole[];
}> = [
  { value: 'FL+FR', label: 'Front Left + Right (FL + FR)', roles: ['FL', 'FR'] },
  { value: 'SL+SR', label: 'Surround Left + Right (SL + SR)', roles: ['SL', 'SR'] },
  { value: 'BL+BR', label: 'Rear Left + Right (BL + BR)', roles: ['BL', 'BR'] },
  { value: 'FC+LFE', label: 'Center + Subwoofer (FC + LFE)', roles: ['FC', 'LFE'] },
  { value: 'MONO', label: 'Mono Sum (1 ch)', roles: ['MONO'] },
  { value: 'FL', label: 'Front Left Only (FL)', roles: ['FL'] },
  { value: 'FR', label: 'Front Right Only (FR)', roles: ['FR'] },
  { value: 'LFE', label: 'Subwoofer Only (LFE)', roles: ['LFE'] },
  { value: '4.0', label: 'Discrete 4.0 (FL/FR/SL/SR)', roles: ['FL', 'FR', 'SL', 'SR'] },
  {
    value: '5.1',
    label: 'Discrete 5.1 (FL/FR/FC/LFE/SL/SR)',
    roles: ['FL', 'FR', 'FC', 'LFE', 'SL', 'SR'],
  },
  {
    value: '7.1',
    label: 'Discrete 7.1 (8 ch)',
    roles: ['FL', 'FR', 'FC', 'LFE', 'SL', 'SR', 'BL', 'BR'],
  },
];

const RECEIVER_LAYOUTS: ReadonlyArray<{ readonly value: ChannelLayoutId; readonly label: string }> =
  [
    { value: 'mono', label: 'Mono (1.0)' },
    { value: '2.0', label: 'Stereo (2.0)' },
    { value: '2.1', label: 'Stereo + Subwoofer (2.1)' },
    { value: '4.0', label: 'Quadraphonic (4.0 — e.g. 2 × Stereo DACs)' },
    { value: '5.1', label: 'Surround (5.1)' },
    { value: '7.1', label: 'Surround (7.1)' },
  ];

const RECEIVER_CODECS: ReadonlyArray<{
  readonly id: MediaCodecId;
  readonly label: string;
  readonly note: string;
}> = [
  { id: 'pcm-f32le', label: 'LPCM (Uncompressed)', note: 'Lossless up to 7.1 / 192 kHz' },
  { id: 'alac', label: 'ALAC (Apple Lossless)', note: 'AirPlay 2 lossless audio' },
  { id: 'flac', label: 'FLAC', note: 'Lossless stereo & multichannel' },
  { id: 'opus', label: 'Opus', note: 'Low-latency multichannel & stereo' },
  { id: 'aac', label: 'AAC', note: 'AirPlay / Cast / DLNA standard' },
  { id: 'ac3', label: 'AC-3 (Dolby Digital 5.1)', note: 'Open FFmpeg libavcodec surround decode' },
  {
    id: 'eac3',
    label: 'E-AC-3 (DD+ 5.1 / 7.1 Bed)',
    note: 'Open FFmpeg channel-bed decode (proprietary Atmos objects require licensed decoder)',
  },
];

function rolesToPresetKey(roles: readonly SpeakerRole[]): string {
  const joined = roles.join('+');
  const exact = ROLE_PRESETS.find((p) => p.roles.join('+') === joined);
  return exact ? exact.value : 'FL+FR';
}

export interface HubMultiOutputMatrixProps {
  readonly draft: HubMediaReceiverConfig;
  readonly physicalOutputs: readonly HubPhysicalAudioDeviceChoice[];
  readonly onChange: (next: HubMediaReceiverConfig) => void;
  readonly onTestPhysicalOutput?: (outputDeviceId: string, role?: SpeakerRole) => void;
}

/**
 * Multi-output synchronized physical hardware matrix + surround codec selector for a Haus Hub.
 * Allows selecting one OR multiple OS audio outputs (e.g., two USB DACs assembled into a
 * delay-compensated 4.0 surround system) and streaming wireless AirPlay/FCast/DLNA/Cast into it.
 */
export function HubMultiOutputMatrix({
  draft,
  physicalOutputs,
  onChange,
  onTestPhysicalOutput,
}: HubMultiOutputMatrixProps) {
  const activeSlots = resolveReceiverPhysicalOutputs(draft);
  const slotById = new Map(activeSlots.map((s) => [s.id, s]));
  const enabledCodecs = new Set(draft.acceptedCodecs ?? DEFAULT_HUB_RECEIVER_CODECS);

  const commitSlots = (nextSlots: readonly HubPhysicalOutputSlot[]) => {
    const enabled = nextSlots.filter((s) => s.enabled);
    const primary = enabled[0]?.id ?? 'disabled';
    const nextLayout: ChannelLayoutId = draft.outputLayout ?? (enabled.length >= 2 ? '4.0' : '2.0');
    onChange({
      ...draft,
      physicalOutputDeviceId: primary,
      physicalOutputs: nextSlots,
      outputLayout: nextLayout,
    });
  };

  const toggleOutput = (choice: HubPhysicalAudioDeviceChoice, enabled: boolean) => {
    const existing = draft.physicalOutputs ?? activeSlots;
    const without = existing.filter((s) => s.id !== choice.id);
    if (!enabled) {
      commitSlots(without);
      return;
    }
    const defaultRoles: readonly SpeakerRole[] =
      without.length === 0 ? ['FL', 'FR'] : without.length === 1 ? ['SL', 'SR'] : ['BL', 'BR'];
    const added: HubPhysicalOutputSlot = {
      id: choice.id,
      label: choice.label,
      enabled: true,
      channelMode: 'auto',
      assignedRoles: defaultRoles,
      delayOffsetMs: 0,
      gainTrimDb: 0,
    };
    commitSlots([...without, added]);
  };

  const updateSlot = (id: string, patch: Partial<HubPhysicalOutputSlot>) => {
    const existing = draft.physicalOutputs ?? activeSlots;
    commitSlots(existing.map((s) => (s.id === id ? { ...s, ...patch } : s)));
  };

  const toggleCodec = (codec: MediaCodecId, on: boolean) => {
    const base = draft.acceptedCodecs ?? DEFAULT_HUB_RECEIVER_CODECS;
    const next = on ? [...new Set([...base, codec])] : base.filter((c) => c !== codec);
    onChange({ ...draft, acceptedCodecs: next.length > 0 ? next : ['pcm-f32le'] });
  };

  return (
    <Stack gapPx={12} style={{ layout: { width: pct(100) } }}>
      <Stack
        gapPx={10}
        style={{
          layout: { width: pct(100), padding: insets(14) },
          material: new SolidMaterial(colorToken('surfaceSecondary')),
          border: { width: 1, color: colorToken('borderSubtle') },
          corners: corners(16),
        }}
      >
        <Stack gapPx={2}>
          <Text size={13} weight={600}>
            Physical Audio Outputs & Multi-Soundcard Sync
          </Text>
          <Text size={11} tone="muted">
            Select one output or combine multiple OS soundcards (for example, two USB DACs as a
            synchronized 4.0 surround system with per-output delay compensation).
          </Text>
        </Stack>

        <Select
          id="receiver-output-layout"
          aria-label="Hub receiver output channel layout"
          value={draft.outputLayout ?? (activeSlots.length >= 2 ? '4.0' : '2.0')}
          items={RECEIVER_LAYOUTS}
          onChange={(val) => onChange({ ...draft, outputLayout: val as ChannelLayoutId })}
        />

        <Stack gapPx={8} style={{ layout: { width: pct(100) } }}>
          {physicalOutputs.map((choice) => {
            const slot = slotById.get(choice.id);
            const checked = Boolean(slot?.enabled);
            return (
              <Stack
                key={choice.id}
                gapPx={8}
                style={{
                  layout: { width: pct(100), padding: insets(10, 12) },
                  material: new SolidMaterial(colorToken('surface')),
                  border: {
                    width: 1,
                    color: checked ? colorToken('border') : colorToken('borderSubtle'),
                  },
                  corners: corners(12),
                }}
              >
                <Row
                  justify="between"
                  align="center"
                  gapPx={8}
                  style={{ layout: { width: pct(100) } }}
                >
                  <Stack gapPx={1} style={{ layout: { flexGrow: 1, minWidth: px(0) } }}>
                    <Text size={12.5} weight={600}>
                      {choice.label}
                    </Text>
                    <Text size={10.5} tone="muted">
                      {checked && slot
                        ? `Active · ${slot.assignedRoles.join('+')} · ${slot.delayOffsetMs > 0 ? `+${slot.delayOffsetMs} ms` : '0 ms'}`
                        : choice.isDefault
                          ? 'System default playback output'
                          : 'Available OS playback output'}
                    </Text>
                  </Stack>
                  <Row align="center" gapPx={6}>
                    {onTestPhysicalOutput && (
                      <HausButton
                        id={`receiver-test-out-${choice.id}`}
                        size="sm"
                        variant="plain"
                        onPress={() =>
                          onTestPhysicalOutput(choice.id, slot?.assignedRoles[0] ?? 'MONO')
                        }
                      >
                        Test
                      </HausButton>
                    )}
                    <HausSwitch
                      id={`receiver-out-toggle-${choice.id}`}
                      aria-label={`Enable ${choice.label}`}
                      checked={checked}
                      onChange={(next) => toggleOutput(choice, next)}
                    />
                  </Row>
                </Row>

                {checked && slot && (
                  <Stack gapPx={8} style={{ layout: { width: pct(100) } }}>
                    <Row gapPx={8} wrap style={{ layout: { width: pct(100) } }}>
                      <Stack gapPx={2} style={{ layout: { flexGrow: 1, minWidth: px(150) } }}>
                        <Text size={10} tone="muted">
                          Channel Mode
                        </Text>
                        <Select
                          id={`receiver-out-mode-${choice.id}`}
                          aria-label={`Channel mode for ${choice.label}`}
                          value={slot.channelMode}
                          items={[
                            { value: 'auto', label: 'Automatic (Hardware)' },
                            { value: 'mono', label: 'Mono (1 ch)' },
                            { value: 'stereo', label: 'Stereo (2 ch)' },
                            { value: 'multichannel', label: 'Multichannel (4+ ch)' },
                          ]}
                          onChange={(val) =>
                            updateSlot(choice.id, { channelMode: val as DeviceChannelMode })
                          }
                        />
                      </Stack>
                      <Stack gapPx={2} style={{ layout: { flexGrow: 1, minWidth: px(170) } }}>
                        <Text size={10} tone="muted">
                          Assigned Surround Channels
                        </Text>
                        <Select
                          id={`receiver-out-roles-${choice.id}`}
                          aria-label={`Assigned channels for ${choice.label}`}
                          value={rolesToPresetKey(slot.assignedRoles)}
                          items={ROLE_PRESETS.map((p) => ({ value: p.value, label: p.label }))}
                          onChange={(val) => {
                            const found = ROLE_PRESETS.find((p) => p.value === val);
                            if (found) updateSlot(choice.id, { assignedRoles: found.roles });
                          }}
                        />
                      </Stack>
                    </Row>

                    <Row gapPx={10} wrap style={{ layout: { width: pct(100) } }}>
                      <Stack style={{ layout: { flexGrow: 1, minWidth: px(140) } }}>
                        <HausSlider
                          id={`receiver-out-delay-${choice.id}`}
                          label="Delay compensation"
                          valueLabel={`${slot.delayOffsetMs} ms`}
                          value={slot.delayOffsetMs}
                          min={0}
                          max={500}
                          step={1}
                          size="sm"
                          onChangeEnd={(delayOffsetMs) => updateSlot(choice.id, { delayOffsetMs })}
                        />
                      </Stack>
                      <Stack style={{ layout: { flexGrow: 1, minWidth: px(140) } }}>
                        <HausSlider
                          id={`receiver-out-trim-${choice.id}`}
                          label="Gain trim"
                          valueLabel={`${slot.gainTrimDb > 0 ? '+' : ''}${slot.gainTrimDb} dB`}
                          value={slot.gainTrimDb}
                          min={-12}
                          max={6}
                          step={0.5}
                          size="sm"
                          onChangeEnd={(gainTrimDb) => updateSlot(choice.id, { gainTrimDb })}
                        />
                      </Stack>
                    </Row>
                  </Stack>
                )}
              </Stack>
            );
          })}
        </Stack>

        <HausSlider
          id="receiver-default-vol"
          label="Default startup volume"
          valueLabel={`${draft.defaultVolumePct}%`}
          value={draft.defaultVolumePct}
          min={5}
          max={100}
          size="sm"
          onChangeEnd={(defaultVolumePct) => onChange({ ...draft, defaultVolumePct })}
        />
        <HausSlider
          id="receiver-max-vol"
          label="Maximum volume ceiling"
          valueLabel={`${draft.maxVolumePct}%`}
          value={draft.maxVolumePct}
          min={20}
          max={100}
          size="sm"
          onChangeEnd={(maxVolumePct) => onChange({ ...draft, maxVolumePct })}
        />
      </Stack>

      <Stack
        gapPx={8}
        style={{
          layout: { width: pct(100), padding: insets(14) },
          material: new SolidMaterial(colorToken('surfaceSecondary')),
          border: { width: 1, color: colorToken('borderSubtle') },
          corners: corners(16),
        }}
      >
        <Text size={13} weight={600}>
          Audio Codecs & Open-Source Surround Decode
        </Text>
        <Text size={11} tone="muted">
          Decoded via @haus/media FFmpeg/libavcodec into discrete multichannel PCM for your Hub
          outputs. E-AC-3 / AC-3 5.1 &amp; 7.1 channel beds are decoded openly; proprietary Dolby
          Atmos object metadata requires licensed decoders.
        </Text>
        {RECEIVER_CODECS.map((codec) => (
          <Row
            key={codec.id}
            justify="between"
            align="center"
            gapPx={8}
            style={{ layout: { width: pct(100) } }}
          >
            <Stack gapPx={1} style={{ layout: { flexGrow: 1, minWidth: px(0) } }}>
              <Text size={12} weight={500}>
                {codec.label}
              </Text>
              <Text size={10.5} tone="muted">
                {codec.note}
              </Text>
            </Stack>
            <HausSwitch
              id={`receiver-codec-${codec.id}`}
              aria-label={`Enable ${codec.label}`}
              checked={enabledCodecs.has(codec.id)}
              onChange={(on) => toggleCodec(codec.id, on)}
            />
          </Row>
        ))}
      </Stack>
    </Stack>
  );
}

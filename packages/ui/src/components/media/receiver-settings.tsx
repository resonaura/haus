/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { useState } from 'react';
import {
  AIRPLAY_RECEIVER_CATEGORIES,
  type AirPlayReceiverCategory,
  type HubMediaReceiverConfig,
  type MediaProtocolId,
  type ReceiverAccessPolicy,
  type SessionArbitrationPolicy,
} from '@haus/core/media';
import { colorToken, corners, insets, pct, rgba } from '../../ir/geometry.js';
import { SolidMaterial } from '../../ir/materials.js';
import {
  HausButton,
  HausSlider,
  HausSwitch,
  Row,
  SelectInput,
  Stack,
  Text,
  TextInput,
} from '../../primitives/index.js';
import { UiIcon } from '../icon.js';

export interface HubPhysicalAudioDeviceChoice {
  readonly id: string;
  readonly label: string;
}

export interface HubReceiverSettingsPanelProps {
  readonly config: HubMediaReceiverConfig;
  readonly rooms?: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  readonly physicalOutputs?: readonly HubPhysicalAudioDeviceChoice[];
  readonly appleHomeReady?: boolean;
  readonly legacyMigrationSummary?: {
    readonly detectedServices: readonly string[];
    readonly targetHostLabel: string;
    readonly canRollback: boolean;
  };
  readonly onSave: (next: HubMediaReceiverConfig) => void;
  readonly onRenameHub?: (hubId: string, newFriendlyName: string) => void;
  readonly onInspectLegacyMigration?: () => void;
  readonly onRollbackLegacyMigration?: () => void;
}

const RECEIVER_PROTOCOL_TOGGLES: ReadonlyArray<{
  readonly id: MediaProtocolId;
  readonly label: string;
  readonly caption: string;
}> = [
  {
    id: 'haus-native',
    label: 'Haus Native Audio',
    caption: 'Lossless multichannel PCM & Opus with microsecond PTS sync',
  },
  {
    id: 'airplay2',
    label: 'AirPlay 2 & RAOP',
    caption: 'Apple iPhone, iPad, Mac & HomePod multiroom streaming',
  },
  {
    id: 'fcast',
    label: 'FCast Receiver',
    caption: 'Open-source low-overhead casting on port 46899',
  },
  {
    id: 'dlna',
    label: 'DLNA / UPnP MediaRenderer',
    caption: 'Universal network audio & TV renderer compatibility',
  },
  {
    id: 'cast',
    label: 'Google Cast (Experimental Developer Certificate)',
    caption:
      'Works with Open Screen dev senders; stock Chrome/Android apps require certified hardware keys',
  },
];

export function HubReceiverSettingsPanel({
  config,
  rooms = [],
  physicalOutputs = [
    { id: 'default', label: 'System Default Output' },
    { id: 'usb-dac', label: 'USB Hi-Fi DAC' },
    { id: 'hdmi-0', label: 'HDMI / DisplayPort Audio' },
    { id: 'spdif', label: 'Optical S/PDIF Output' },
  ],
  appleHomeReady = false,
  legacyMigrationSummary,
  onSave,
  onRenameHub,
  onInspectLegacyMigration,
  onRollbackLegacyMigration,
}: HubReceiverSettingsPanelProps) {
  const [draft, setDraft] = useState<HubMediaReceiverConfig>(config);
  const categoryMeta = AIRPLAY_RECEIVER_CATEGORIES[draft.airplayCategory];

  const toggleProtocol = (proto: MediaProtocolId, enabled: boolean) => {
    const nextList = enabled
      ? [...new Set([...draft.enabledProtocols, proto])]
      : draft.enabledProtocols.filter((p) => p !== proto);
    setDraft({ ...draft, enabledProtocols: nextList });
  };

  return (
    <Stack id={`hub-receiver-${config.hubId}`} gapPx={14} style={{ layout: { width: pct(100) } }}>
      <Row justify="between" align="center" style={{ layout: { width: pct(100) } }}>
        <Stack gapPx={2}>
          <Text size={10} weight={600} tone="muted">
            UNIVERSAL HUB RECEIVER · {config.hubId}
          </Text>
          <Text size={17} weight={600}>
            {draft.friendlyName}
          </Text>
        </Stack>
        <HausSwitch
          id="receiver-master-enable"
          aria-label="Enable media receiver on this Hub"
          checked={draft.enabled}
          onChange={(enabled) => setDraft({ ...draft, enabled })}
        />
      </Row>

      <Stack
        gapPx={10}
        style={{
          layout: { width: pct(100), padding: insets(14) },
          material: new SolidMaterial(colorToken('surfaceSecondary')),
          border: { width: 1, color: colorToken('borderSubtle') },
          corners: corners(16),
        }}
      >
        <Text size={13} weight={600}>
          Identity & Room
        </Text>
        <TextInput
          id="receiver-friendly-name"
          ariaLabel="Hub & receiver friendly name"
          value={draft.friendlyName}
          placeholder="e.g. Living Room Hub"
          onChange={(friendlyName) => setDraft({ ...draft, friendlyName })}
        />
        <Text size={11} tone="muted">
          Renaming updates AirPlay, FCast, DLNA, Intercom, and cluster views while keeping technical
          ID {config.hubId} and pairings intact.
        </Text>

        {rooms.length > 0 && (
          <SelectInput
            id="receiver-room-select"
            ariaLabel="Assigned room"
            value={draft.roomId ?? ''}
            options={[
              { value: '', label: 'Unassigned room' },
              ...rooms.map((r) => ({ value: r.id, label: r.name })),
            ]}
            onChange={(roomId) => setDraft({ ...draft, roomId: roomId || undefined })}
          />
        )}

        <SelectInput
          id="receiver-airplay-category"
          ariaLabel="AirPlay advertised device category"
          value={draft.airplayCategory}
          options={Object.values(AIRPLAY_RECEIVER_CATEGORIES).map((c) => ({
            value: c.category,
            label: `AirPlay Picker Icon: ${c.label}`,
          }))}
          onChange={(val) =>
            setDraft({ ...draft, airplayCategory: val as AirPlayReceiverCategory })
          }
        />
        <Text size={11} tone="muted">
          {categoryMeta.applePickerGlyphBehavior}
        </Text>
      </Stack>

      <Stack
        gapPx={10}
        style={{
          layout: { width: pct(100), padding: insets(14) },
          material: new SolidMaterial(colorToken('surfaceSecondary')),
          border: { width: 1, color: colorToken('borderSubtle') },
          corners: corners(16),
        }}
      >
        <Text size={13} weight={600}>
          Physical Audio Output & Volume Safety
        </Text>
        <SelectInput
          id="receiver-physical-output"
          ariaLabel="Physical audio hardware output"
          value={draft.physicalOutputDeviceId}
          options={physicalOutputs.map((o) => ({ value: o.id, label: o.label }))}
          onChange={(physicalOutputDeviceId) => setDraft({ ...draft, physicalOutputDeviceId })}
        />
        <HausSlider
          id="receiver-default-vol"
          label="Default startup volume"
          valueLabel={`${draft.defaultVolumePct}%`}
          value={draft.defaultVolumePct}
          min={5}
          max={100}
          size="sm"
          onChangeEnd={(defaultVolumePct) => setDraft({ ...draft, defaultVolumePct })}
        />
        <HausSlider
          id="receiver-max-vol"
          label="Maximum volume ceiling"
          valueLabel={`${draft.maxVolumePct}%`}
          value={draft.maxVolumePct}
          min={20}
          max={100}
          size="sm"
          onChangeEnd={(maxVolumePct) => setDraft({ ...draft, maxVolumePct })}
        />
      </Stack>

      <Stack
        gapPx={10}
        style={{
          layout: { width: pct(100), padding: insets(14) },
          material: new SolidMaterial(colorToken('surfaceSecondary')),
          border: { width: 1, color: colorToken('borderSubtle') },
          corners: corners(16),
        }}
      >
        <Text size={13} weight={600}>
          Simultaneous Receiver Protocols
        </Text>
        {RECEIVER_PROTOCOL_TOGGLES.map((item) => {
          const checked = draft.enabledProtocols.includes(item.id);
          return (
            <Row
              key={item.id}
              justify="between"
              align="center"
              gapPx={10}
              style={{ layout: { width: pct(100) } }}
            >
              <Stack gapPx={2} style={{ layout: { flexGrow: 1 } }}>
                <Text size={12.5} weight={500}>
                  {item.label}
                </Text>
                <Text size={11} tone="muted">
                  {item.caption}
                </Text>
              </Stack>
              <HausSwitch
                id={`receiver-proto-${item.id}`}
                aria-label={item.label}
                checked={checked}
                onChange={(next) => toggleProtocol(item.id, next)}
              />
            </Row>
          );
        })}
      </Stack>

      <Stack
        gapPx={10}
        style={{
          layout: { width: pct(100), padding: insets(14) },
          material: new SolidMaterial(colorToken('surfaceSecondary')),
          border: { width: 1, color: colorToken('borderSubtle') },
          corners: corners(16),
        }}
      >
        <Text size={13} weight={600}>
          Access Control, Arbitration & Apple Home
        </Text>
        <SelectInput
          id="receiver-access-policy"
          ariaLabel="Who can stream to this Hub"
          value={draft.accessPolicy}
          options={[
            { value: 'home-members', label: 'Authenticated Home Members (Recommended)' },
            { value: 'paired-devices', label: 'Trusted Paired Devices Only' },
            { value: 'pin-protected', label: 'Require On-Screen / Setup PIN' },
            { value: 'disabled', label: 'Disabled' },
          ]}
          onChange={(val) => setDraft({ ...draft, accessPolicy: val as ReceiverAccessPolicy })}
        />
        <SelectInput
          id="receiver-arbitration-policy"
          ariaLabel="Competing session policy"
          value={draft.arbitrationPolicy}
          options={[
            {
              value: 'prioritize-intercom',
              label: 'Prioritize Intercom & Duck Active Music (Recommended)',
            },
            { value: 'replace', label: 'New stream replaces current playback' },
            { value: 'reject-when-busy', label: 'Keep current playback when busy' },
            { value: 'mix', label: 'Mix compatible authorized streams' },
            { value: 'ask', label: 'Ask before replacing active playback' },
          ]}
          onChange={(val) =>
            setDraft({ ...draft, arbitrationPolicy: val as SessionArbitrationPolicy })
          }
        />
        <Row justify="between" align="center" style={{ layout: { width: pct(100) } }}>
          <Stack gapPx={2} style={{ layout: { flexGrow: 1 } }}>
            <Text size={12.5} weight={500}>
              Apple Home AirPlay 2 Speaker Accessory
            </Text>
            <Text size={11} tone="muted">
              {appleHomeReady
                ? 'PTP timing active — ready to add in Apple Home > Add Accessory'
                : 'Requires PTP clock service (UDP 319/320) on Linux Hub host for multiroom Apple Home sync'}
            </Text>
          </Stack>
          <HausSwitch
            id="receiver-apple-home"
            aria-label="Enable Apple Home AirPlay 2 speaker onboarding"
            checked={draft.appleHomeEnabled}
            onChange={(appleHomeEnabled) => setDraft({ ...draft, appleHomeEnabled })}
          />
        </Row>
      </Stack>

      {legacyMigrationSummary && (
        <Stack
          gapPx={8}
          style={{
            layout: { width: pct(100), padding: insets(14) },
            material: new SolidMaterial(rgba(255, 159, 10, 0.1)),
            border: { width: 1, color: rgba(255, 159, 10, 0.3) },
            corners: corners(16),
          }}
        >
          <Row align="center" gapPx={8}>
            <UiIcon name="refresh-cw" size={15} />
            <Text size={13} weight={600}>
              Legacy Audio Sync Migration ({legacyMigrationSummary.targetHostLabel})
            </Text>
          </Row>
          <Text size={11.5} tone="muted">
            {legacyMigrationSummary.detectedServices.length > 0
              ? `Detected legacy services: ${legacyMigrationSummary.detectedServices.join(', ')}. Haus backs up configs before cutover.`
              : 'Inspect existing Shairport Sync / NQPTP services safely using runtime SSH credentials.'}
          </Text>
          <Row gapPx={8}>
            {onInspectLegacyMigration && (
              <HausButton
                id="migration-inspect"
                size="sm"
                variant="secondary"
                onPress={onInspectLegacyMigration}
              >
                Inspect host
              </HausButton>
            )}
            {legacyMigrationSummary.canRollback && onRollbackLegacyMigration && (
              <HausButton
                id="migration-rollback"
                size="sm"
                variant="outline"
                onPress={onRollbackLegacyMigration}
              >
                Rollback cutover
              </HausButton>
            )}
          </Row>
        </Stack>
      )}

      <Row justify="end" style={{ layout: { width: pct(100) } }}>
        <HausButton
          id="receiver-save"
          variant="primary"
          size="sm"
          onPress={() => {
            if (draft.friendlyName.trim() && draft.friendlyName.trim() !== config.friendlyName) {
              onRenameHub?.(config.hubId, draft.friendlyName.trim());
            }
            onSave({ ...draft, friendlyName: draft.friendlyName.trim() || config.friendlyName });
          }}
        >
          Save receiver settings
        </HausButton>
      </Row>
    </Stack>
  );
}

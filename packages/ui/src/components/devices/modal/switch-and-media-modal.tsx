/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useTouchBar } from '@haus/touchbar/react';
import { useEffect, useState } from 'react';
import { colorToken, corners, insets, pct, px } from '../../../ir/geometry.js';
import { SolidMaterial } from '../../../ir/materials.js';
import { useHausUi } from '../../../primitives/context.js';
import {
  Grid,
  HausButton,
  HausSlider,
  Row,
  ScrollView,
  SelectInput,
  Stack,
  Text,
} from '../../../primitives/index.js';
import type { DeviceBrandIconInput } from '../../brand/types.js';
import type { UiIconName } from '../../icons.js';
import { AppleTvRemotePanel, MediaArtworkHero } from './apple-tv-remote.js';
import { DeviceModalOrbStage, DeviceModalSurfaceCard, DevicePresetPills } from './surfaces.js';

export interface DeviceMetricPill {
  readonly label: string;
  readonly value: string;
}

export function SwitchActionModalPanel({
  deviceAction,
  idPrefix,
  kind,
  active,
  stateLabel,
  caption,
  iconName = 'power',
  metrics = [],
  disabled,
  onActivate,
}: {
  readonly idPrefix: string;
  readonly kind: 'toggle' | 'press' | 'run';
  readonly deviceAction?: import('../../../controls/haptics.js').DeviceHapticAction;
  readonly active: boolean;
  readonly stateLabel: string;
  readonly caption?: string;
  readonly iconName?: UiIconName;
  readonly metrics?: readonly DeviceMetricPill[];
  readonly disabled: boolean;
  readonly onActivate?: () => void;
}) {
  useTouchBar(
    {
      title: 'Device',
      context: idPrefix,
      items:
        kind === 'toggle' && onActivate
          ? [{ id: 'power', label: active ? 'Turn off' : 'Turn on', disabled }]
          : [],
    },
    () => onActivate?.(),
    20,
  );
  return (
    <Stack gapPx={12} style={{ layout: { width: pct(100) } }}>
      <DeviceModalOrbStage
        id={kind === 'toggle' ? `${idPrefix}-orb` : `${idPrefix}-press`}
        iconName={iconName}
        stateLabel={stateLabel}
        caption={
          caption ??
          (kind === 'toggle'
            ? active
              ? 'Tap the power orb to turn off'
              : 'Tap the power orb to turn on'
            : kind === 'run'
              ? 'Tap to trigger immediately'
              : 'Tap to send button press')
        }
        active={active}
        disabled={disabled || !onActivate}
        ariaLabel={stateLabel}
        onPress={onActivate}
        deviceAction={kind === 'toggle' ? deviceAction : undefined}
        footer={
          onActivate && kind !== 'toggle' ? (
            <HausButton
              id={`${idPrefix}-action`}
              size="md"
              variant="secondary"
              fullWidth
              disabled={disabled}
              onPress={onActivate}
            >
              {kind === 'run' ? 'Run now' : 'Press button'}
            </HausButton>
          ) : undefined
        }
      />

      {metrics.length > 0 && (
        <Grid columns={2} gapPx={8}>
          {metrics.map((metric) => (
            <Stack
              key={metric.label}
              gapPx={2}
              style={{
                layout: { padding: insets(10, 12) },
                material: new SolidMaterial(colorToken('surfaceSecondary')),
                border: { width: 1, color: colorToken('borderSubtle') },
                corners: corners(14),
              }}
            >
              <Text size={10.5} tone="muted">
                {metric.label}
              </Text>
              <Text size={13.5} weight={600} mono>
                {metric.value}
              </Text>
            </Stack>
          ))}
        </Grid>
      )}
    </Stack>
  );
}

export function MediaModalPanel({
  idPrefix,
  title,
  subtitle,
  appName,
  source,
  sources,
  artworkUrl,
  isAppleTv = false,
  brandDevice,
  playing,
  poweredOn,
  volumePct,
  muted = false,
  canPrevious,
  canPlayPause,
  canNext,
  canPower,
  canVolume,
  canMute = false,
  canSelectSource = false,
  canRemote,
  disabled,
  onPrevious,
  onPlayPause,
  onNext,
  onPower,
  onVolume,
  onToggleMute,
  onSelectSource,
  onRemoteCommand,
}: {
  readonly idPrefix: string;
  readonly title: string;
  readonly subtitle: string;
  readonly appName?: string;
  readonly source?: string;
  readonly sources?: readonly string[];
  readonly artworkUrl?: string;
  readonly isAppleTv?: boolean;
  readonly brandDevice?: DeviceBrandIconInput;
  readonly playing: boolean;
  readonly poweredOn: boolean;
  readonly volumePct: number;
  readonly muted?: boolean;
  readonly canPrevious: boolean;
  readonly canPlayPause: boolean;
  readonly canNext: boolean;
  readonly canPower: boolean;
  readonly canVolume: boolean;
  readonly canMute?: boolean;
  readonly canSelectSource?: boolean;
  readonly canRemote: boolean;
  readonly disabled: boolean;
  readonly onPrevious?: () => void;
  readonly onPlayPause?: () => void;
  readonly onNext?: () => void;
  readonly onPower?: () => void;
  readonly onVolume?: (pctValue: number) => void;
  readonly onToggleMute?: (nextMuted: boolean) => void;
  readonly onSelectSource?: (nextSource: string) => void;
  readonly onRemoteCommand?: (command: string) => void;
}) {
  const { viewport } = useHausUi();
  useTouchBar(
    {
      title,
      context: idPrefix,
      items: [
        ...(canPrevious && onPrevious ? [{ id: 'previous', label: 'Previous', disabled }] : []),
        ...(canPlayPause && onPlayPause
          ? [{ id: 'play', label: playing ? 'Pause' : 'Play', disabled }]
          : []),
        ...(canNext && onNext ? [{ id: 'next', label: 'Next', disabled }] : []),
        ...(canMute && onToggleMute
          ? [{ id: 'mute', label: muted ? 'Unmute' : 'Mute', disabled }]
          : []),
        ...(canPower && onPower
          ? [{ id: 'power', label: poweredOn ? 'Turn off' : 'Turn on', disabled }]
          : []),
      ],
    },
    (id) => {
      if (id === 'previous') onPrevious?.();
      else if (id === 'play') onPlayPause?.();
      else if (id === 'next') onNext?.();
      else if (id === 'mute') onToggleMute?.(!muted);
      else if (id === 'power') onPower?.();
    },
    20,
  );
  const [draftVol, setDraftVol] = useState<number>();
  useEffect(() => {
    setDraftVol(undefined);
  }, [volumePct]);
  const shownVol = draftVol ?? volumePct;
  const hasRemote = Boolean(canRemote && onRemoteCommand);
  const twoColumn = hasRemote && viewport.width >= 680;
  const sourceList = sources?.filter((item) => item.trim().length > 0) ?? [];

  const artworkCard = (
    <MediaArtworkHero
      idPrefix={idPrefix}
      title={title}
      subtitle={subtitle}
      appName={appName}
      source={source}
      artworkUrl={artworkUrl}
      isAppleTv={isAppleTv}
      brandDevice={brandDevice}
      playing={playing}
      poweredOn={poweredOn}
      canPrevious={canPrevious}
      canPlayPause={canPlayPause}
      canNext={canNext}
      canPower={canPower}
      showPowerInHero={!hasRemote}
      disabled={disabled}
      onPrevious={onPrevious}
      onPlayPause={onPlayPause}
      onNext={onNext}
      onPower={onPower}
    />
  );

  const sourcesCard =
    canSelectSource && sourceList.length > 0 && onSelectSource ? (
      <DeviceModalSurfaceCard title="Apps & Inputs" badge={source}>
        {sourceList.length <= 6 ? (
          <DevicePresetPills<string>
            idPrefix={`${idPrefix}-source`}
            disabled={disabled}
            items={sourceList.map((item) => ({
              label: item,
              value: item,
              active: item === source,
            }))}
            onSelect={onSelectSource}
          />
        ) : (
          <SelectInput
            id={`${idPrefix}-source-select`}
            ariaLabel="Select app or input"
            value={source ?? sourceList[0] ?? ''}
            options={sourceList.map((item) => ({ value: item, label: item }))}
            disabled={disabled}
            onChange={onSelectSource}
          />
        )}
      </DeviceModalSurfaceCard>
    ) : null;

  const audioCard =
    (canVolume && onVolume) || (canMute && onToggleMute) ? (
      <DeviceModalSurfaceCard
        title="Audio"
        badge={muted ? 'Muted' : canVolume ? `${shownVol}%` : undefined}
      >
        {canVolume && onVolume && (
          <>
            <HausSlider
              id={`${idPrefix}-volume`}
              label="Volume"
              valueLabel={muted ? 'Muted' : `${shownVol}%`}
              value={shownVol}
              min={0}
              max={100}
              size="lg"
              disabled={disabled}
              onChange={setDraftVol}
              onChangeEnd={(next) => {
                setDraftVol(undefined);
                if (next !== volumePct) onVolume(next);
              }}
            />
            <DevicePresetPills
              idPrefix={`${idPrefix}-vol`}
              disabled={disabled}
              items={[
                { label: 'Mute', value: 0, active: muted || shownVol === 0 },
                { label: '25%', value: 25, active: !muted && Math.abs(shownVol - 25) <= 4 },
                { label: '50%', value: 50, active: !muted && Math.abs(shownVol - 50) <= 4 },
                { label: '75%', value: 75, active: !muted && Math.abs(shownVol - 75) <= 4 },
              ]}
              onSelect={(value) => {
                if (value === 0 && canMute && onToggleMute) {
                  onToggleMute(!muted);
                  return;
                }
                if (muted && canMute && onToggleMute) onToggleMute(false);
                onVolume(value);
              }}
            />
          </>
        )}
        {(!canVolume || !onVolume) && canMute && onToggleMute && (
          <HausButton
            id={`${idPrefix}-mute-btn`}
            variant={muted ? 'secondary' : 'outline'}
            size="sm"
            disabled={disabled}
            onPress={() => onToggleMute(!muted)}
          >
            {muted ? 'Unmute audio' : 'Mute audio'}
          </HausButton>
        )}
      </DeviceModalSurfaceCard>
    ) : null;

  const remoteCard =
    hasRemote && onRemoteCommand ? (
      <AppleTvRemotePanel
        idPrefix={`${idPrefix}-remote`}
        isAppleTv={isAppleTv}
        playing={playing}
        poweredOn={poweredOn}
        muted={muted}
        canPower={canPower}
        canMute={canMute}
        stretchHeight={twoColumn}
        disabled={disabled}
        onCommand={onRemoteCommand}
        onPlayPause={canPlayPause ? onPlayPause : undefined}
        onPower={onPower}
        onToggleMute={onToggleMute}
      />
    ) : null;

  if (twoColumn && remoteCard) {
    return (
      <Row align="stretch" gapPx={16} style={{ layout: { width: pct(100), minHeight: px(0) } }}>
        <ScrollView
          id={`${idPrefix}-scroll`}
          orientation="vertical"
          hideScrollBar
          style={{
            layout: {
              flexGrow: 1,
              minWidth: px(250),
              maxHeight: px(400),
              minHeight: px(0),
              direction: 'column',
            },
          }}
        >
          <Stack gapPx={12} style={{ layout: { width: pct(100) } }}>
            {artworkCard}
            {sourcesCard}
            {audioCard}
          </Stack>
        </ScrollView>
        <Stack style={{ layout: { width: px(236), flexShrink: 0, alignSelf: 'stretch' } }}>
          {remoteCard}
        </Stack>
      </Row>
    );
  }

  return (
    <Stack gapPx={12} style={{ layout: { width: pct(100) } }}>
      {artworkCard}
      {remoteCard}
      {sourcesCard}
      {audioCard}
    </Stack>
  );
}

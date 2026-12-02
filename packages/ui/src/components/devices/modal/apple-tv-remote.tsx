/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useEffect, useRef, useState } from 'react';
import type { RemoteRingItem, RingDirection } from '@haus/core/remote';
import { colorToken, corners, insets, pct, px } from '../../../ir/geometry.js';
import { LiquidGlassMaterial, SolidMaterial } from '../../../ir/materials.js';
import { useHausUi } from '../../../primitives/context.js';
import { GlassRim } from '../../../primitives/glass-rim.js';
import { Box, Image, Pressable, Row, Stack, Text } from '../../../primitives/index.js';
import { resolveColorToCss } from '../../../renderers/contract.js';
import { DeviceBrandIcon } from '../../brand/device-icon.js';
import type { DeviceBrandIconInput } from '../../brand/types.js';
import { UiIcon } from '../../icon.js';
import { RemoteKeyFace } from '../../remotes/keys.js';
import { RemoteRing } from '../../remotes/ring.js';
import { DeviceModalSurfaceCard } from './surfaces.js';

const FLASH_MS = 280;

const APPLE_TV_RING_ITEM: RemoteRingItem = {
  id: 'apple-tv-pad',
  type: 'ring',
  col: 0,
  row: 0,
  size: 3,
  keys: {
    up: { tone: 'default' },
    right: { tone: 'default' },
    down: { tone: 'default' },
    left: { tone: 'default' },
    center: { tone: 'default' },
  },
};

const DIRECTION_COMMANDS: Readonly<Record<RingDirection, string>> = {
  up: 'up',
  right: 'right',
  down: 'down',
  left: 'left',
  center: 'select',
};

export interface AppleTvRemotePanelProps {
  readonly idPrefix?: string;
  readonly title?: string;
  readonly isAppleTv?: boolean;
  readonly playing?: boolean;
  readonly poweredOn?: boolean;
  readonly muted?: boolean;
  readonly canPower?: boolean;
  readonly canMute?: boolean;
  readonly stretchHeight?: boolean;
  readonly disabled: boolean;
  readonly onCommand: (command: string) => void;
  readonly onPlayPause?: () => void;
  readonly onPower?: () => void;
  readonly onToggleMute?: (nextMuted: boolean) => void;
}

/**
 * Tactile Apple TV Siri Remote surface assembled directly from the shared Remotes
 * primitives (`RemoteRing`, `RemoteKeyFace`, `remoteButtonCorners`, `remoteTonePalette`).
 */
export function AppleTvRemotePanel({
  idPrefix = 'remote',
  title,
  isAppleTv = false,
  playing = false,
  poweredOn = true,
  muted = false,
  canPower = false,
  canMute = false,
  stretchHeight = false,
  disabled,
  onCommand,
  onPlayPause,
  onPower,
  onToggleMute,
}: AppleTvRemotePanelProps) {
  const [flashKey, setFlashKey] = useState<string | null>(null);
  const [flashDir, setFlashDir] = useState<RingDirection | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => () => clearTimeout(timer.current), []);

  const flash = (key?: string, direction?: RingDirection) => {
    clearTimeout(timer.current);
    setFlashKey(key ?? null);
    setFlashDir(direction ?? null);
    timer.current = setTimeout(() => {
      setFlashKey(null);
      setFlashDir(null);
    }, FLASH_MS);
  };

  const triggerCommand = (command: string, flashId = command) => {
    flash(flashId, undefined);
    onCommand(command);
  };

  const flashingDirections = flashDir ? new Set<RingDirection>([flashDir]) : undefined;
  const headingLabel = title ?? (isAppleTv ? 'Siri Remote' : 'Remote');

  return (
    <Stack
      id={`${idPrefix}-card`}
      align="center"
      gapPx={14}
      dataAttrs={{ 'data-haus-glass-rim': 'managed', 'data-haus-apple-tv-remote': 'remotes-style' }}
      style={{
        layout: {
          width: pct(100),
          ...(stretchHeight ? { flexGrow: 1, height: pct(100), justifyContent: 'between' } : {}),
          padding: insets(16, 18, 18, 18),
          position: 'relative',
          overflow: 'hidden',
        },
        material: new SolidMaterial(colorToken('surfaceSecondary')),
        border: { width: 1, color: colorToken('border') },
        corners: corners(24, 'superellipse', 1.4),
      }}
    >
      <Row
        justify="between"
        align="center"
        gapPx={8}
        style={{ layout: { width: pct(100), position: 'relative', zIndex: 1 } }}
      >
        <Text
          size={12}
          weight={600}
          tone="secondary"
          style={{
            typography: { maxLines: 1, truncate: true },
            layout: { minWidth: px(0), flexGrow: 1 },
          }}
        >
          {headingLabel}
        </Text>
        {canPower && onPower && (
          <RemoteKeyFace
            id={`${idPrefix}-power`}
            keyDef={{ label: '', icon: 'power', tone: 'default' }}
            width={32}
            height={32}
            shape="circle"
            flashing={flashKey === 'power'}
            disabled={disabled}
            ariaLabel={poweredOn ? 'Turn off Apple TV' : 'Turn on Apple TV'}
            onPress={() => {
              flash('power');
              onPower();
            }}
          />
        )}
      </Row>

      <Stack align="center" gapPx={14} style={{ layout: { position: 'relative', zIndex: 1 } }}>
        <RemoteRing
          item={APPLE_TV_RING_ITEM}
          diameter={172}
          flashingDirections={flashingDirections}
          disabled={disabled}
          onPress={(direction) => {
            flash(undefined, direction);
            onCommand(DIRECTION_COMMANDS[direction]);
          }}
        />

        <Row justify="between" align="center" style={{ layout: { width: px(172) } }}>
          <RemoteKeyFace
            id={`${idPrefix}-menu`}
            keyDef={{ label: '', icon: 'corner-up-left', tone: 'default' }}
            width={48}
            height={48}
            shape="circle"
            flashing={flashKey === 'menu'}
            disabled={disabled}
            ariaLabel="Back"
            onPress={() => triggerCommand('menu')}
          />
          <RemoteKeyFace
            id={`${idPrefix}-home`}
            keyDef={{ label: '', icon: isAppleTv ? 'tv-minimal' : 'house', tone: 'default' }}
            width={48}
            height={48}
            shape="circle"
            flashing={flashKey === 'home'}
            disabled={disabled}
            ariaLabel="Home"
            onPress={() => triggerCommand('home')}
          />
          <RemoteKeyFace
            id={`${idPrefix}-play_pause`}
            keyDef={{ label: '', icon: playing ? 'pause' : 'play', tone: 'default' }}
            width={48}
            height={48}
            shape="circle"
            flashing={flashKey === 'play_pause'}
            disabled={disabled}
            ariaLabel={playing ? 'Pause' : 'Play'}
            onPress={() => {
              flash('play_pause');
              if (onPlayPause) onPlayPause();
              else onCommand('play_pause');
            }}
          />
        </Row>

        {canMute && onToggleMute && (
          <Row justify="center" align="center" style={{ layout: { width: px(172) } }}>
            <RemoteKeyFace
              id={`${idPrefix}-mute`}
              keyDef={{
                label: '',
                icon: 'volume-x',
                tone: muted ? 'warning' : 'default',
              }}
              width={48}
              height={48}
              shape="circle"
              flashing={flashKey === 'mute'}
              disabled={disabled}
              ariaLabel={muted ? 'Unmute volume' : 'Mute volume'}
              onPress={() => {
                flash('mute');
                onToggleMute(!muted);
              }}
            />
          </Row>
        )}
      </Stack>

      <Text
        size={11}
        tone="muted"
        style={{ typography: { align: 'center' }, layout: { position: 'relative', zIndex: 1 } }}
      >
        {disabled ? 'Remote unavailable' : 'Tap ring or keys to control'}
      </Text>

      <GlassRim preset="card" radiusPx={23} opacity={0.48} />
    </Stack>
  );
}

export function MediaArtworkHero({
  idPrefix,
  title,
  subtitle,
  appName,
  source,
  artworkUrl,
  isAppleTv = false,
  brandDevice,
  playing,
  poweredOn,
  canPrevious,
  canPlayPause,
  canNext,
  canPower,
  showPowerInHero,
  disabled,
  onPrevious,
  onPlayPause,
  onNext,
  onPower,
}: {
  readonly idPrefix: string;
  readonly title: string;
  readonly subtitle: string;
  readonly appName?: string;
  readonly source?: string;
  readonly artworkUrl?: string;
  readonly isAppleTv?: boolean;
  readonly brandDevice?: DeviceBrandIconInput;
  readonly playing: boolean;
  readonly poweredOn: boolean;
  readonly canPrevious: boolean;
  readonly canPlayPause: boolean;
  readonly canNext: boolean;
  readonly canPower: boolean;
  readonly showPowerInHero: boolean;
  readonly disabled: boolean;
  readonly onPrevious?: () => void;
  readonly onPlayPause?: () => void;
  readonly onNext?: () => void;
  readonly onPower?: () => void;
}) {
  const { theme, viewport } = useHausUi();
  const artMaterial = viewport.reducedTransparency
    ? new SolidMaterial(colorToken('controlFill'))
    : new LiquidGlassMaterial({
        tintColor: theme.color('materialTop'),
        blurRadius: theme.palette.blur.glass,
        refractionStrength: 16,
        saturation: 1.38,
        tintOpacity: 0.24,
        rimPreset: 'card',
      });

  const circleBtnStyle = {
    layout: {
      width: px(34),
      height: px(34),
      alignItems: 'center' as const,
      justifyContent: 'center' as const,
    },
    corners: corners(999, 'round'),
    material: new SolidMaterial(colorToken('controlFill')),
    border: { width: 1, color: colorToken('borderSubtle') },
    cursor: disabled ? ('not-allowed' as const) : ('pointer' as const),
    transitionMs: 150,
    states: {
      hover: { material: new SolidMaterial(colorToken('controlFillHover')) },
      pressed: { transform: { scale: 0.94 } },
    },
  };

  const resolvedBrand: DeviceBrandIconInput = brandDevice ?? {
    name: isAppleTv ? 'Apple TV' : title,
    primaryEntityId: isAppleTv ? 'media_player.apple_tv' : 'media_player.media',
    category: 'media',
  };

  const badgeLabel = !poweredOn ? 'Standby' : playing ? 'Playing' : 'Paused';
  const headerTitle = appName || source || (isAppleTv ? 'Apple TV' : 'Now playing');
  const artInk = resolveColorToCss(colorToken('textPrimary'), theme, false);
  const showTransport = Boolean(
    (canPrevious && onPrevious) ||
    (canPlayPause && onPlayPause) ||
    (canNext && onNext) ||
    (showPowerInHero && canPower && onPower),
  );

  return (
    <DeviceModalSurfaceCard title={headerTitle} badge={badgeLabel}>
      <Row align="center" gapPx={12} style={{ layout: { width: pct(100) } }}>
        <Box
          style={{
            layout: {
              width: px(72),
              height: px(68),
              flexShrink: 0,
              alignItems: 'center',
              justifyContent: 'center',
              position: 'relative',
              overflow: 'hidden',
            },
            material: artMaterial,
            border: { width: 1, color: colorToken('border') },
            corners: corners(16, 'superellipse', 1.4),
          }}
        >
          {artworkUrl ? (
            <Image
              src={artworkUrl}
              alt={title}
              objectFit="cover"
              style={{
                layout: { width: pct(100), height: pct(100) },
                corners: corners(16, 'superellipse', 1.4),
              }}
            />
          ) : (
            <DeviceBrandIcon device={resolvedBrand} size={36} color={artInk} />
          )}
          <GlassRim preset="card" radiusPx={15} opacity={0.4} />
        </Box>

        <Stack gapPx={3} style={{ layout: { minWidth: px(0), flexGrow: 1 } }}>
          <Text size={15.5} weight={600} style={{ typography: { maxLines: 2, truncate: true } }}>
            {title}
          </Text>
          <Text size={12} tone="muted" style={{ typography: { maxLines: 1, truncate: true } }}>
            {subtitle}
          </Text>
          {source && appName && source !== appName && (
            <Text size={11} tone="muted" style={{ typography: { maxLines: 1, truncate: true } }}>
              {`Source: ${source}`}
            </Text>
          )}
        </Stack>

        {showTransport && (
          <Row align="center" gapPx={6} style={{ layout: { flexShrink: 0 } }}>
            {canPrevious && onPrevious && (
              <Pressable
                id={`${idPrefix}-previous`}
                ariaLabel="Previous track"
                disabled={disabled}
                onActivate={onPrevious}
                style={circleBtnStyle}
              >
                <UiIcon name="skip-back" size={15} />
              </Pressable>
            )}
            {canPlayPause && onPlayPause && (
              <Pressable
                id={`${idPrefix}-play-pause`}
                ariaLabel={playing ? 'Pause' : 'Play'}
                disabled={disabled}
                onActivate={onPlayPause}
                style={{
                  layout: {
                    width: px(42),
                    height: px(42),
                    alignItems: 'center',
                    justifyContent: 'center',
                  },
                  corners: corners(999, 'round'),
                  material: new SolidMaterial(colorToken('accent')),
                  cursor: disabled ? 'not-allowed' : 'pointer',
                  transitionMs: 150,
                  states: {
                    hover: { opacity: 0.9 },
                    pressed: { transform: { scale: 0.95 } },
                  },
                }}
              >
                <UiIcon
                  name={playing ? 'pause' : 'play'}
                  size={17}
                  color={resolveColorToCss(colorToken('accentForeground'), theme, false)}
                />
              </Pressable>
            )}
            {canNext && onNext && (
              <Pressable
                id={`${idPrefix}-next`}
                ariaLabel="Next track"
                disabled={disabled}
                onActivate={onNext}
                style={circleBtnStyle}
              >
                <UiIcon name="skip-forward" size={15} />
              </Pressable>
            )}
            {showPowerInHero && canPower && onPower && (
              <Pressable
                id={`${idPrefix}-power`}
                ariaLabel={poweredOn ? 'Turn off' : 'Turn on'}
                disabled={disabled}
                deviceAction={poweredOn ? 'off' : 'on'}
                onActivate={onPower}
                style={circleBtnStyle}
              >
                <UiIcon name="power" size={14} />
              </Pressable>
            )}
          </Row>
        )}
      </Row>
    </DeviceModalSurfaceCard>
  );
}

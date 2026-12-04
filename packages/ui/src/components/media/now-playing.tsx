/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import {
  interpolatePlaybackPosition,
  MEDIA_PROTOCOL_CAPABILITIES,
  type UnifiedNowPlayingSession,
} from '@haus/core/media';
import { memo, useEffect, useState } from 'react';
import { colorToken, corners, insets, pct, px, rgba } from '../../ir/geometry.js';
import { LiquidGlassMaterial, SolidMaterial } from '../../ir/materials.js';
import {
  Box,
  GlassRim,
  Grid,
  HausButton,
  HausSlider,
  Pressable,
  Row,
  Stack,
  Text,
} from '../../primitives/index.js';
import { UiIcon } from '../icon.js';
import { MediaMeterLeaf } from './meter-bar.js';
import { MediaVolumeSlider } from './volume.js';

function formatClockSec(sec?: number): string {
  if (sec === undefined || !Number.isFinite(sec) || sec < 0) return '0:00';
  const whole = Math.floor(sec);
  const mins = Math.floor(whole / 60);
  const rem = whole % 60;
  return `${mins}:${String(rem).padStart(2, '0')}`;
}

/**
 * Isolated leaf progress bar: 1 Hz local timestamp interpolation updates ONLY this leaf,
 * keeping parent Now Playing and Home dashboard trees at 0 unnecessary rerenders!
 */
const NowPlayingProgressLeaf = memo(function NowPlayingProgressLeaf({
  idPrefix,
  session,
  onSeek,
}: {
  readonly idPrefix: string;
  readonly session: UnifiedNowPlayingSession;
  readonly onSeek?: (positionSec: number) => void;
}) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (session.state !== 'playing' || session.durationSec === undefined) return;
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [session.state, session.durationSec, session.positionUpdatedAtMs]);

  if (session.durationSec === undefined || session.durationSec <= 0) {
    return null;
  }

  const currentSec = interpolatePlaybackPosition(session, nowMs) ?? 0;
  if (session.supportedControls.seek && onSeek) {
    return (
      <HausSlider
        id={`${idPrefix}-seek`}
        label="Position"
        valueLabel={`${formatClockSec(currentSec)} / ${formatClockSec(session.durationSec)}`}
        value={Math.round(currentSec)}
        min={0}
        max={Math.max(1, Math.round(session.durationSec))}
        size="sm"
        onChangeEnd={onSeek}
      />
    );
  }

  const ratioPct = Math.max(0, Math.min(100, (currentSec / session.durationSec) * 100));
  return (
    <Stack gapPx={4} style={{ layout: { width: pct(100) } }}>
      <Box
        style={{
          layout: { width: pct(100), height: px(4), overflow: 'hidden' },
          material: new SolidMaterial(colorToken('surface')),
          corners: corners(2),
        }}
      >
        <Box
          style={{
            layout: { width: pct(ratioPct), height: pct(100) },
            material: new SolidMaterial(colorToken('textPrimary')),
            corners: corners(2),
            transitionMs: 250,
          }}
        />
      </Box>
      <Row justify="between" style={{ layout: { width: pct(100) } }}>
        <Text size={10} tone="muted" mono>
          {formatClockSec(currentSec)}
        </Text>
        <Text size={10} tone="muted" mono>
          {formatClockSec(session.durationSec)}
        </Text>
      </Row>
    </Stack>
  );
});

export function isActiveNowPlayingState(state: UnifiedNowPlayingSession['state']): boolean {
  return state === 'playing' || state === 'paused' || state === 'buffering';
}

export function NowPlayingPillBar({
  session,
  onPlayPause,
  onNext,
  onOpenPicker,
  onExpand,
}: {
  readonly session: UnifiedNowPlayingSession;
  readonly onPlayPause?: () => void;
  readonly onNext?: () => void;
  readonly onOpenPicker?: () => void;
  readonly onExpand?: () => void;
}) {
  if (!isActiveNowPlayingState(session.state)) {
    return null;
  }
  const playing = session.state === 'playing';
  const destinationLabel = session.groupName ?? session.destinationNames.join(' + ');

  return (
    <Box
      id={`now-playing-pill-${session.sessionId}`}
      role="region"
      ariaLabel={`Now Playing: ${session.title ?? 'Audio'} on ${destinationLabel}`}
      style={{
        layout: {
          display: 'flex',
          direction: 'row',
          alignItems: 'center',
          justifyContent: 'between',
          gap: px(12),
          width: pct(100),
          padding: insets(8, 12),
          position: 'relative',
          overflow: 'hidden',
        },
        corners: corners(18),
        material: new LiquidGlassMaterial({
          blurRadius: 24,
          tintColor: rgba(0, 0, 0, 0.42),
          tintOpacity: 0.42,
          rimPreset: 'none',
        }),
      }}
    >
      <GlassRim preset="card" radiusPx={18} />
      <Pressable
        id="now-playing-expand"
        ariaLabel="Expand Now Playing details"
        onActivate={onExpand}
        style={{
          layout: {
            display: 'flex',
            direction: 'row',
            alignItems: 'center',
            gap: px(10),
            flexGrow: 1,
            minWidth: px(0),
          },
        }}
      >
        <Box
          style={{
            layout: {
              width: px(38),
              height: px(38),
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
            },
            corners: corners(10),
            material: new SolidMaterial(colorToken('surfaceSecondary')),
          }}
        >
          <UiIcon name={playing ? 'waves' : 'music'} size={18} />
        </Box>
        <Stack gapPx={1} style={{ layout: { minWidth: px(0), flexGrow: 1, flexShrink: 1 } }}>
          <Text size={13} weight={600} style={{ typography: { maxLines: 1 } }}>
            {session.title ?? 'System Audio'}
          </Text>
          <Text size={11} tone="muted" style={{ typography: { maxLines: 1 } }}>
            {[session.artist ?? session.sourceApp, destinationLabel].filter(Boolean).join(' · ')}
          </Text>
        </Stack>
      </Pressable>

      <Row align="center" gapPx={6}>
        {session.supportedControls.playPause && onPlayPause && (
          <Pressable
            id="now-playing-pill-play"
            ariaLabel={playing ? 'Pause' : 'Play'}
            onActivate={onPlayPause}
            style={{
              layout: {
                width: px(32),
                height: px(32),
                alignItems: 'center',
                justifyContent: 'center',
              },
              corners: corners(999, 'round'),
              material: new SolidMaterial(colorToken('surface')),
            }}
          >
            <UiIcon name={playing ? 'pause' : 'play'} size={15} />
          </Pressable>
        )}
        {session.supportedControls.next && onNext && (
          <Pressable
            id="now-playing-pill-next"
            ariaLabel="Next track"
            onActivate={onNext}
            style={{
              layout: {
                width: px(32),
                height: px(32),
                alignItems: 'center',
                justifyContent: 'center',
              },
              corners: corners(999, 'round'),
              material: new SolidMaterial(colorToken('surface')),
            }}
          >
            <UiIcon name="skip-forward" size={15} />
          </Pressable>
        )}
        {onOpenPicker && (
          <Pressable
            id="now-playing-pill-route"
            ariaLabel="Choose speakers"
            onActivate={onOpenPicker}
            style={{
              layout: {
                width: px(32),
                height: px(32),
                alignItems: 'center',
                justifyContent: 'center',
              },
              corners: corners(999, 'round'),
              material: new SolidMaterial(rgba(48, 209, 88, 0.18)),
            }}
          >
            <UiIcon name="speaker" size={15} />
          </Pressable>
        )}
      </Row>
    </Box>
  );
}

export function NowPlayingSessionCard({
  session,
  onPlayPause,
  onPrevious,
  onNext,
  onStop,
  onSeek,
  onVolume,
  onToggleMute,
  onOpenDestinations,
}: {
  readonly session: UnifiedNowPlayingSession;
  readonly onPlayPause?: () => void;
  readonly onPrevious?: () => void;
  readonly onNext?: () => void;
  readonly onStop?: () => void;
  readonly onSeek?: (positionSec: number) => void;
  readonly onVolume?: (volumePct: number) => void;
  readonly onToggleMute?: (muted: boolean) => void;
  readonly onOpenDestinations?: () => void;
}) {
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const playing = session.state === 'playing';
  const protoLabel = session.activeProtocol
    ? MEDIA_PROTOCOL_CAPABILITIES[session.activeProtocol].label
    : session.authoritativeSource === 'ha-entity'
      ? 'Device Integration'
      : 'Haus Audio';
  const destinationTitle = session.groupName ?? session.destinationNames.join(', ');

  return (
    <Stack
      id={`now-playing-card-${session.sessionId}`}
      gapPx={12}
      style={{
        layout: { width: pct(100), padding: insets(16) },
        material: new SolidMaterial(colorToken('card')),
        corners: corners(22),
        border: { width: 1, color: colorToken('border') },
      }}
    >
      <Row justify="between" align="start" gapPx={12} style={{ layout: { width: pct(100) } }}>
        <Row align="center" gapPx={12} style={{ layout: { flexGrow: 1, minWidth: px(0) } }}>
          <Box
            style={{
              layout: {
                width: px(54),
                height: px(54),
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              },
              corners: corners(14),
              material: new SolidMaterial(colorToken('surface')),
              border: { width: 1, color: colorToken('border') },
            }}
          >
            <UiIcon name={playing ? 'disc-3' : 'music'} size={24} />
          </Box>
          <Stack gapPx={3} style={{ layout: { flexGrow: 1, minWidth: px(0) } }}>
            <Text size={10} weight={600} tone="muted">
              {`${destinationTitle.toUpperCase()} · ${protoLabel}${session.formatSummary ? ` · ${session.formatSummary}` : ''}`}
            </Text>
            <Text size={16} weight={600}>
              {session.title ?? 'Live System Audio'}
            </Text>
            <Text size={12} tone="muted">
              {[session.artist, session.album, session.sourceApp].filter(Boolean).join(' — ') ||
                (playing ? 'Playing now' : session.state)}
            </Text>
          </Stack>
        </Row>

        <Row gapPx={6}>
          {onOpenDestinations && (
            <HausButton
              id={`np-route-${session.sessionId}`}
              size="sm"
              variant="plain"
              onPress={onOpenDestinations}
            >
              Speakers
            </HausButton>
          )}
          {session.diagnostics && (
            <HausButton
              id={`np-diag-${session.sessionId}`}
              size="sm"
              variant="plain"
              onPress={() => setShowDiagnostics((v) => !v)}
            >
              {showDiagnostics ? 'Hide stats' : 'Signal'}
            </HausButton>
          )}
        </Row>
      </Row>

      <NowPlayingProgressLeaf
        idPrefix={`np-${session.sessionId}`}
        session={session}
        onSeek={onSeek}
      />

      {playing && <MediaMeterLeaf routeId={session.sessionId} />}

      <Row justify="between" align="center" gapPx={12} style={{ layout: { width: pct(100) } }}>
        <Row align="center" gapPx={8}>
          {session.supportedControls.previous && onPrevious && (
            <HausButton
              id={`np-prev-${session.sessionId}`}
              size="sm"
              variant="plain"
              aria-label="Previous track"
              onPress={onPrevious}
            >
              <UiIcon name="skip-back" size={15} />
            </HausButton>
          )}
          {session.supportedControls.playPause && onPlayPause && (
            <HausButton
              id={`np-play-${session.sessionId}`}
              size="sm"
              variant="filled"
              aria-label={playing ? 'Pause' : 'Play'}
              onPress={onPlayPause}
            >
              <Row align="center" gapPx={6}>
                <UiIcon name={playing ? 'pause' : 'play'} size={14} />
                <Text size={12}>{playing ? 'Pause' : 'Play'}</Text>
              </Row>
            </HausButton>
          )}
          {session.supportedControls.next && onNext && (
            <HausButton
              id={`np-next-${session.sessionId}`}
              size="sm"
              variant="plain"
              aria-label="Next track"
              onPress={onNext}
            >
              <UiIcon name="skip-forward" size={15} />
            </HausButton>
          )}
          {session.supportedControls.stop && onStop && (
            <HausButton
              id={`np-stop-${session.sessionId}`}
              size="sm"
              variant="plain"
              aria-label="Stop playback"
              onPress={onStop}
            >
              <UiIcon name="square" size={14} />
            </HausButton>
          )}
        </Row>

        {session.supportedControls.mute && onToggleMute && (
          <HausButton
            id={`np-mute-${session.sessionId}`}
            size="sm"
            variant={session.muted ? 'filled' : 'plain'}
            aria-label={session.muted ? 'Unmute' : 'Mute'}
            onPress={() => onToggleMute(!session.muted)}
          >
            <UiIcon name={session.muted ? 'volume-x' : 'volume-2'} size={15} />
          </HausButton>
        )}
      </Row>

      {session.supportedControls.volume && onVolume && (
        <MediaVolumeSlider
          id={`np-vol-${session.sessionId}`}
          label="Volume"
          volumePct={session.volumePct}
          muted={session.muted}
          size="md"
          onVolume={onVolume}
        />
      )}

      {showDiagnostics && session.diagnostics && (
        <Grid columns={3} gapPx={8}>
          {[
            { label: 'Latency', value: `${session.diagnostics.latencyMs.toFixed(1)} ms` },
            { label: 'Jitter', value: `${session.diagnostics.jitterMs.toFixed(2)} ms` },
            { label: 'Clock Drift', value: `${session.diagnostics.driftPpm.toFixed(1)} ppm` },
            { label: 'Packet Loss', value: `${session.diagnostics.packetLossPct.toFixed(2)}%` },
            { label: 'Buffer', value: session.diagnostics.bufferHealth },
            {
              label: 'Signal Path',
              value: session.diagnostics.bitPerfect
                ? 'Bit-Perfect'
                : session.diagnostics.transcoding
                  ? 'Transcoded'
                  : 'DSP Processed',
            },
          ].map((stat) => (
            <Stack
              key={stat.label}
              gapPx={2}
              style={{
                layout: { padding: insets(8, 10) },
                material: new SolidMaterial(colorToken('surface')),
                corners: corners(10),
              }}
            >
              <Text size={10} tone="muted">
                {stat.label}
              </Text>
              <Text size={12} weight={600} mono>
                {stat.value}
              </Text>
            </Stack>
          ))}
        </Grid>
      )}

      <GlassRim preset="card" variant="card" radiusPx={20} />
    </Stack>
  );
}

/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useEffect, useRef, useState } from 'react';
import type { CameraPreviewSnapshot } from '@haus/core/transport';
import { CameraStill } from '@haus/ui/components';
import { colorToken, corners, insets, pct, px, rgba, SolidMaterial } from '@kgx/ir';
import {
  Box,
  RemoteButton,
  RemoteItem,
  RemoteScope,
  RemoteSection,
  RemoteText,
  useKgxUi,
  useViewingUnit,
} from '@kgx/ui';
import type {
  CameraModalVideoRenderer,
  CameraStreamingContext,
  DemoCameraPreviewResolver,
} from '../camera/ports.js';
import type { HomeDashboard } from '../home/model.js';

export type TvCamera = HomeDashboard['cameras'][number];
export type TvCameraSnapshot = (
  id: string,
  cachedOnly?: boolean,
) => Promise<CameraPreviewSnapshot | null>;

/** Pictures are read again this often while somebody looks at them. */
const REFRESH_MS = 20_000;

function useStill(id: string, read: TvCameraSnapshot | undefined): string | undefined {
  const [src, setSrc] = useState<string>();
  useEffect(() => {
    if (!read) return undefined;
    let shown = true;
    const load = (cachedOnly: boolean) =>
      read(id, cachedOnly).then(
        (picture) =>
          void (shown && picture && setSrc(typeof picture === 'string' ? picture : picture.image)),
        () => undefined,
      );
    void load(true).then(() => load(false));
    const timer = setInterval(() => void load(false), REFRESH_MS);
    return () => {
      shown = false;
      clearInterval(timer);
    };
  }, [id, read]);
  return src;
}

function CameraCard({
  camera,
  still,
  preferred,
  onOpen,
}: {
  readonly camera: TvCamera;
  readonly still?: string;
  readonly preferred: boolean;
  readonly onOpen: () => void;
}) {
  const unit = useViewingUnit();
  return (
    <RemoteItem
      id={`tv-camera-${camera.id}`}
      ariaLabel={[camera.name, camera.room, camera.available ? '' : 'Not reachable']
        .filter(Boolean)
        .join(', ')}
      preferred={preferred}
      onPress={onOpen}
      style={{
        layout: {
          position: 'relative',
          width: px(256 * unit),
          height: px(144 * unit),
          flexShrink: 0,
          overflow: 'hidden',
        },
        material: new SolidMaterial(colorToken('surfaceSecondary')),
      }}
    >
      {still && <CameraStill src={still} alt="" fill />}
      <Box
        style={{
          layout: {
            position: 'absolute',
            inset: { left: px(8 * unit), bottom: px(8 * unit) },
            maxWidth: pct(90),
            padding: insets(3 * unit, 8 * unit),
          },
          corners: corners(8 * unit),
          material: new SolidMaterial(rgba(0, 0, 0, 0.6)),
        }}
      >
        <RemoteText size={12} weight={600} color={rgba(255, 255, 255)}>
          {camera.available ? camera.name : `${camera.name} · Not reachable`}
        </RemoteText>
      </Box>
    </RemoteItem>
  );
}

function LoadedCameraCard({
  read,
  demoStill,
  ...card
}: Parameters<typeof CameraCard>[0] & {
  readonly read?: TvCameraSnapshot;
  readonly demoStill?: string;
}) {
  const still = useStill(card.camera.id, read);
  return <CameraCard {...card} still={demoStill ?? still} />;
}

/**
 * Pictures of cameras. They are private, and a TV shows them to whoever walks in. So it shows none
 * until somebody has said that this TV may.
 */
export function CamerasPage({
  cameras,
  allowed,
  read,
  demoPreview,
  onAllow,
  onOpen,
}: {
  readonly cameras: readonly TvCamera[];
  readonly allowed: boolean;
  readonly read?: TvCameraSnapshot;
  readonly demoPreview?: DemoCameraPreviewResolver;
  readonly onAllow: () => void;
  readonly onOpen: (id: string) => void;
}) {
  if (!allowed)
    return (
      <RemoteSection title="Cameras are hidden on this TV">
        <Box style={{ layout: { width: pct(100) } }}>
          <RemoteText size={13} lines={3} color={colorToken('textSecondary')}>
            Everybody in the room would see them. You can show them here, and hide them again in
            Settings.
          </RemoteText>
        </Box>
        <RemoteButton id="tv-cameras-allow" label="Show cameras here" preferred onPress={onAllow} />
      </RemoteSection>
    );
  return (
    <RemoteSection title="Cameras">
      {cameras.length === 0 && (
        <RemoteText size={13} color={colorToken('textSecondary')}>
          No cameras in this home.
        </RemoteText>
      )}
      {cameras.map((camera, index) => (
        <LoadedCameraCard
          key={camera.id}
          camera={camera}
          read={read}
          demoStill={demoPreview?.(camera.demoScene, index)}
          preferred={index === 0}
          onOpen={() => onOpen(camera.id)}
        />
      ))}
    </RemoteSection>
  );
}

/** One camera over the whole screen, until Back. The hub streams it only while this is there. */
export function CameraScreen({
  camera,
  streaming,
  renderVideo,
  still,
  onClose,
}: {
  readonly camera: TvCamera;
  readonly streaming?: CameraStreamingContext;
  readonly renderVideo?: CameraModalVideoRenderer;
  readonly still?: string;
  readonly onClose: () => void;
}) {
  const { host } = useKgxUi();
  const unit = useViewingUnit();
  const [state, setState] = useState<'connecting' | 'playing' | 'stopped'>('connecting');
  const [attempt, setAttempt] = useState(0);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => host.subscribeEscape?.(() => close.current()), [host]);
  const hub = streaming?.hub;
  const streams = streaming?.streams;
  useEffect(() => {
    if (!hub || !streams) return undefined;
    const view = new AbortController();
    const release = streams.hold(hub, camera.id, view.signal);
    return () => {
      view.abort();
      release();
    };
  }, [camera.id, hub, streams]);
  const plays = Boolean(streaming && renderVideo && camera.available);
  return (
    <RemoteScope
      id="tv-camera"
      modal
      ariaLabel={camera.name}
      style={{
        layout: { position: 'absolute', inset: insets(0), zIndex: 20, overflow: 'hidden' },
        material: new SolidMaterial(rgba(0, 0, 0)),
      }}
    >
      {still && <CameraStill src={still} alt={camera.name} fill />}
      {plays &&
        streaming &&
        renderVideo?.({
          id: `tv-stream-${camera.id}`,
          cameraId: camera.id,
          hub: streaming.hub,
          spec: { original: false, startSeconds: 0, seekRevision: 0, attempt },
          playing: true,
          muted: true,
          fill: true,
          onAudioState: undefined,
          onLoadedData: () => undefined,
          onPlaying: () => setState('playing'),
          onEnded: () => setState('stopped'),
          onError: () => setState('stopped'),
        })}
      <Box
        style={{
          layout: {
            position: 'absolute',
            inset: { left: px(48 * unit), right: px(48 * unit), bottom: px(27 * unit) },
            display: 'flex',
            direction: 'row',
            alignItems: 'center',
            justifyContent: 'between',
            gap: px(16 * unit),
            padding: insets(9 * unit, 9 * unit, 9 * unit, 20 * unit),
          },
          // Words over a picture are read only on a plate of their own.
          corners: corners(26 * unit, 'round'),
          material: new SolidMaterial(rgba(18, 18, 20, 0.82)),
        }}
      >
        <RemoteText size={16} weight={600} color={rgba(255, 255, 255)}>
          {[
            camera.name,
            plays && state === 'connecting' ? 'Connecting…' : '',
            state === 'stopped' || (!plays && !still) ? 'Not available now' : '',
          ]
            .filter(Boolean)
            .join(' · ')}
        </RemoteText>
        <Box style={{ layout: { display: 'flex', direction: 'row', gap: px(10 * unit) } }}>
          {state === 'stopped' && (
            <RemoteButton
              id="tv-camera-retry"
              label="Try again"
              tone="filled"
              onPress={() => {
                setState('connecting');
                setAttempt((value) => value + 1);
              }}
            />
          )}
          <RemoteButton id="tv-camera-close" label="Close" preferred onPress={onClose} />
        </Box>
      </Box>
    </RemoteScope>
  );
}

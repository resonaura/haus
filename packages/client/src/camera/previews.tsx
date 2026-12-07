/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useEffect, useState } from 'react';
import { demoCameraFallbackSvgDataUri, type CameraPreviewSnapshot } from '@haus/core/transport';
import {
  CameraPreviewTile,
  cameraPreviewMediaStyle,
  DashboardGrid,
  UiIcon,
} from '@haus/ui/components';
import { Box, Image } from '@haus/ui/primitives';
import { insets, pct } from '@haus/ui/ir';
import type { DemoCameraPreviewResolver } from './ports.js';

export function LiveCameraThumbnail({
  cameraId,
  name,
  demo,
  demoScene,
  index,
  available = true,
  fetchSnapshot,
  demoPreviewSrc = demoCameraFallbackSvgDataUri,
  onSnapshotLoaded,
  onOfflineChange,
  onRecoveryChange,
}: {
  cameraId: string;
  name: string;
  demo?: boolean;
  demoScene?: string;
  index: number;
  available?: boolean;
  fetchSnapshot?: (id: string, cachedOnly?: boolean) => Promise<CameraPreviewSnapshot | null>;
  demoPreviewSrc?: DemoCameraPreviewResolver;
  onSnapshotLoaded?: (timestamp: number) => void;
  onOfflineChange?: (offline: boolean) => void;
  onRecoveryChange?: (recovering: boolean) => void;
}) {
  const [liveSrc, setLiveSrc] = useState<string | null>(null);
  const [revealed, setRevealed] = useState(false);

  useEffect(() => {
    setLiveSrc(null);
    setRevealed(false);
  }, [cameraId, demo]);

  useEffect(() => {
    if (demo) {
      onOfflineChange?.(false);
      onRecoveryChange?.(false);
      return;
    }
    if (!fetchSnapshot) return;
    if (!available) {
      onOfflineChange?.(true);
      onRecoveryChange?.(false);
      let active = true;
      void fetchSnapshot(cameraId, true)
        .then((next) => {
          if (active && next) setLiveSrc(typeof next === 'string' ? next : next.image);
        })
        .catch(() => undefined);
      return () => {
        active = false;
      };
    }
    let alive = true;
    let isOffline = false;
    let offlineTimer: ReturnType<typeof setTimeout> | undefined;
    let recoveryTimer: ReturnType<typeof setTimeout> | undefined;

    const armOfflineTimer = () => {
      if (offlineTimer) clearTimeout(offlineTimer);
      offlineTimer = setTimeout(() => {
        if (!alive) return;
        isOffline = true;
        onOfflineChange?.(true);
      }, 30_000);
    };

    armOfflineTimer();
    let pending = false;
    const poll = () => {
      if (pending) return;
      pending = true;
      void fetchSnapshot(cameraId)
        .then((next) => {
          if (!alive || !next) return;
          const now = Date.now();
          setLiveSrc(typeof next === 'string' ? next : next.image);
          if (typeof next !== 'string' && !next.fresh) {
            isOffline = true;
            onOfflineChange?.(true);
            onRecoveryChange?.(false);
            return;
          }
          armOfflineTimer();
          if (isOffline) {
            isOffline = false;
            onOfflineChange?.(false);
            onRecoveryChange?.(true);
            if (recoveryTimer) clearTimeout(recoveryTimer);
            recoveryTimer = setTimeout(() => {
              if (alive) onRecoveryChange?.(false);
            }, 1200);
          }
          onSnapshotLoaded?.(typeof next === 'string' ? now : (next.capturedAt ?? next.receivedAt));
        })
        .catch(() => undefined)
        .finally(() => {
          pending = false;
        });
    };
    poll();
    const timer = setInterval(poll, 10_000);
    return () => {
      alive = false;
      clearInterval(timer);
      if (offlineTimer) clearTimeout(offlineTimer);
      if (recoveryTimer) clearTimeout(recoveryTimer);
    };
  }, [
    available,
    cameraId,
    demo,
    fetchSnapshot,
    onOfflineChange,
    onRecoveryChange,
    onSnapshotLoaded,
  ]);

  const src = demo ? demoPreviewSrc(demoScene, index) : liveSrc;
  if (!src && !demo && !available) return null;

  return (
    <Box style={{ layout: { position: 'relative', width: pct(100), height: pct(100) } }}>
      <Box
        motion={{
          initial: { opacity: 1 },
          animate: { opacity: revealed ? 0 : 1 },
          durationMs: 260,
          ease: 'easeOut',
        }}
        style={{
          layout: {
            position: 'absolute',
            inset: insets(0),
            width: pct(100),
            height: pct(100),
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          },
          pointerEvents: 'none',
        }}
      >
        <UiIcon name="camera" size={27} />
      </Box>
      {src ? (
        <Box
          motion={{
            initial: { opacity: 0 },
            animate: { opacity: revealed ? 1 : 0 },
            durationMs: 460,
            ease: [0.2, 0.7, 0.2, 1],
          }}
          style={{
            layout: {
              position: 'absolute',
              inset: insets(0),
              width: pct(100),
              height: pct(100),
            },
            pointerEvents: 'none',
          }}
        >
          <Image
            src={src}
            alt={name}
            ariaHidden
            objectFit="cover"
            transitionMs={demo ? undefined : 220}
            onLoad={() => setRevealed(true)}
            style={cameraPreviewMediaStyle}
          />
        </Box>
      ) : null}
    </Box>
  );
}

function CameraPreviewItem({
  camera,
  index,
  demo,
  fetchSnapshot,
  demoPreviewSrc,
  onOpen,
  onReorder,
  onContextMenu,
}: {
  readonly camera: {
    id: string;
    name: string;
    room?: string;
    label?: string;
    demoScene?: string;
    available?: boolean;
  };
  readonly index: number;
  readonly demo?: boolean;
  readonly fetchSnapshot?: (
    id: string,
    cachedOnly?: boolean,
  ) => Promise<CameraPreviewSnapshot | null>;
  readonly demoPreviewSrc?: DemoCameraPreviewResolver;
  readonly onOpen: (id: string) => void;
  readonly onReorder?: (id: string, direction: -1 | 1) => void;
  readonly onContextMenu?: (id: string) => void;
}) {
  const sourceOffline = !demo && camera.available === false;
  const [updatedAt, setUpdatedAt] = useState(0);
  const [offline, setOffline] = useState(sourceOffline);
  const [recovering, setRecovering] = useState(false);

  useEffect(() => {
    setOffline(sourceOffline);
  }, [sourceOffline]);

  const isOffline = !demo && (offline || sourceOffline);
  return (
    <Box
      style={{ layout: { width: pct(100) } }}
      onKeyDown={
        onReorder
          ? (event) => {
              if (event.altKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
                event.preventDefault();
                onReorder(camera.id, event.key === 'ArrowLeft' ? -1 : 1);
              }
            }
          : undefined
      }
    >
      <CameraPreviewTile
        id={`preview-${camera.id}`}
        name={camera.name}
        label={camera.label ?? camera.name}
        room={camera.room}
        demo={Boolean(demo)}
        updatedAt={updatedAt}
        offline={isOffline}
        recovering={recovering}
        preview={
          <LiveCameraThumbnail
            cameraId={camera.id}
            name={camera.name}
            demo={demo}
            demoScene={camera.demoScene}
            index={index}
            available={camera.available !== false}
            fetchSnapshot={fetchSnapshot}
            demoPreviewSrc={demoPreviewSrc}
            onSnapshotLoaded={setUpdatedAt}
            onOfflineChange={setOffline}
            onRecoveryChange={setRecovering}
          />
        }
        onSecondaryPress={onContextMenu ? () => onContextMenu(camera.id) : undefined}
        onOpen={() => onOpen(camera.id)}
      />
    </Box>
  );
}

export function CameraPreviews({
  cameras,
  columns,
  demo,
  fetchSnapshot,
  demoPreviewSrc,
  onOpen,
  onReorder,
  onContextMenu,
}: {
  cameras: readonly {
    id: string;
    name: string;
    room?: string;
    label?: string;
    demoScene?: string;
    available?: boolean;
  }[];
  columns: number;
  demo?: boolean;
  fetchSnapshot?: (id: string, cachedOnly?: boolean) => Promise<CameraPreviewSnapshot | null>;
  demoPreviewSrc?: DemoCameraPreviewResolver;
  onOpen: (id: string) => void;
  onReorder?: (id: string, direction: -1 | 1) => void;
  onContextMenu?: (id: string) => void;
}) {
  return (
    <DashboardGrid columns={columns}>
      {cameras.map((camera, index) => (
        <CameraPreviewItem
          key={camera.id}
          camera={camera}
          index={index}
          demo={demo}
          fetchSnapshot={fetchSnapshot}
          demoPreviewSrc={demoPreviewSrc}
          onOpen={onOpen}
          onReorder={onReorder}
          onContextMenu={onContextMenu}
        />
      ))}
    </DashboardGrid>
  );
}

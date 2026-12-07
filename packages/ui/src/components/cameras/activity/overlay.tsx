/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type {
  CameraEventActivityMap,
  CameraEventObservation,
  CameraEventTrack,
} from '@haus/core/transport';
import { corners, insets, pct, px, rgba, type ColorValue } from '../../../ir/geometry.js';
import { SolidMaterial } from '../../../ir/materials.js';
import { Box, Pressable, Row, Text } from '../../../primitives/index.js';

export interface ActiveOverlayBox {
  readonly key: string;
  readonly trackIndex: number;
  readonly frameIndex: number;
  readonly frameOffsetMs: number;
  readonly kind: string;
  readonly label: string;
  readonly personName?: string;
  readonly confidence: number;
  readonly box: readonly [number, number, number, number];
}

const KIND_COLORS: Readonly<Record<string, ColorValue>> = {
  person: rgba(74, 222, 128, 0.95),
  pet: rgba(251, 191, 36, 0.95),
  vehicle: rgba(96, 165, 250, 0.95),
  package: rgba(244, 114, 182, 0.95),
  object: rgba(192, 132, 252, 0.95),
  motion: rgba(226, 232, 240, 0.85),
};

function kindColor(kind: string): ColorValue {
  return KIND_COLORS[kind] ?? rgba(255, 255, 255, 0.9);
}

function formatOffsetLabel(offsetMs: number): string {
  const totalSeconds = Math.max(0, Math.round(offsetMs / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

/**
 * Selects the closest bounding boxes per track for the active video playback timestamp.
 * Falls back to each track's best keyframe when `playbackOffsetMs` is omitted.
 */
export function resolveOverlayDetections(
  map: CameraEventActivityMap | undefined,
  playbackOffsetMs?: number,
  windowMs = 1500,
): ActiveOverlayBox[] {
  if (!map) return [];
  if (playbackOffsetMs === undefined || !Number.isFinite(playbackOffsetMs)) {
    return map.tracks.map((track) => ({
      key: `track-${track.trackIndex}-${track.bestFrameIndex}`,
      trackIndex: track.trackIndex,
      frameIndex: track.bestFrameIndex,
      frameOffsetMs: track.bestFrameOffsetMs,
      kind: track.kind,
      label: track.label,
      personName: track.personName,
      confidence: track.bestConfidence,
      box: track.bestBox,
    }));
  }

  const byTrack = new Map<number, { obs: CameraEventObservation; dist: number }>();
  for (const obs of map.observations) {
    const dist = Math.abs(obs.frameOffsetMs - playbackOffsetMs);
    if (dist > windowMs) continue;
    const prev = byTrack.get(obs.trackIndex);
    if (!prev || dist < prev.dist) {
      byTrack.set(obs.trackIndex, { obs, dist });
    }
  }

  const results: ActiveOverlayBox[] = [];
  for (const { obs } of byTrack.values()) {
    results.push({
      key: `obs-${obs.trackIndex}-${obs.frameIndex}`,
      trackIndex: obs.trackIndex,
      frameIndex: obs.frameIndex,
      frameOffsetMs: obs.frameOffsetMs,
      kind: obs.kind,
      label: obs.label,
      personName: obs.personName,
      confidence: obs.confidence,
      box: obs.box,
    });
  }

  if (results.length === 0) {
    for (const track of map.tracks) {
      if (Math.abs(track.bestFrameOffsetMs - playbackOffsetMs) <= windowMs) {
        results.push({
          key: `best-${track.trackIndex}-${track.bestFrameIndex}`,
          trackIndex: track.trackIndex,
          frameIndex: track.bestFrameIndex,
          frameOffsetMs: track.bestFrameOffsetMs,
          kind: track.kind,
          label: track.label,
          personName: track.personName,
          confidence: track.bestConfidence,
          box: track.bestBox,
        });
      }
    }
  }

  return results.sort((a, b) => a.trackIndex - b.trackIndex);
}

export interface CameraActivityOverlayProps {
  readonly map?: CameraEventActivityMap;
  readonly playbackOffsetMs?: number;
  readonly showBoxes?: boolean;
  readonly showPaths?: boolean;
  readonly showHeatmap?: boolean;
  readonly showTrackChips?: boolean;
  readonly onJumpToFrame?: (offsetMs: number, track: CameraEventTrack) => void;
}

/**
 * Portable spatial detection overlay rendered over recorded camera playback.
 * Displays synced object/person bounding boxes, movement paths, optional heatmap cells,
 * and quick-jump track chips to seek straight to each object's clearest frame.
 */
export function CameraActivityOverlay({
  map,
  playbackOffsetMs,
  showBoxes = true,
  showPaths = true,
  showHeatmap = false,
  showTrackChips = true,
  onJumpToFrame,
}: CameraActivityOverlayProps) {
  if (!map || (map.tracks.length === 0 && map.observations.length === 0)) return null;

  const activeBoxes = showBoxes ? resolveOverlayDetections(map, playbackOffsetMs) : [];
  const maxHeat = map.heatmap.reduce((max, cell) => Math.max(max, cell.count), 1);
  const cols = Math.max(1, map.grid.cols);
  const rows = Math.max(1, map.grid.rows);

  return (
    <Box
      id="camera-activity-overlay"
      style={{
        layout: {
          position: 'absolute',
          inset: insets(0),
          width: pct(100),
          height: pct(100),
          overflow: 'hidden',
        },
        pointerEvents: 'none',
      }}
    >
      {showHeatmap &&
        map.heatmap.map((cell) => {
          const intensity = Math.max(0.08, Math.min(0.42, (cell.count / maxHeat) * 0.42));
          return (
            <Box
              key={`heat-${cell.cellX}-${cell.cellY}`}
              ariaHidden
              style={{
                layout: {
                  position: 'absolute',
                  inset: {
                    left: pct((cell.cellX / cols) * 100),
                    top: pct((cell.cellY / rows) * 100),
                  },
                  width: pct(100 / cols),
                  height: pct(100 / rows),
                },
                material: new SolidMaterial(rgba(251, 146, 60, intensity)),
                pointerEvents: 'none',
              }}
            />
          );
        })}

      {showPaths &&
        map.tracks.map((track) => {
          const color = kindColor(track.kind);
          return track.path.map((point, index) => (
            <Box
              key={`path-${track.trackIndex}-${point.frameIndex}-${index}`}
              ariaHidden
              style={{
                layout: {
                  position: 'absolute',
                  inset: {
                    left: pct(clampUnit(point.x) * 100),
                    top: pct(clampUnit(point.y) * 100),
                  },
                  width: px(6),
                  height: px(6),
                },
                material: new SolidMaterial(color),
                corners: corners(99),
                opacity: 0.55,
                pointerEvents: 'none',
              }}
            />
          ));
        })}

      {activeBoxes.map((item) => {
        const x1 = clampUnit(item.box[0]);
        const y1 = clampUnit(item.box[1]);
        const x2 = clampUnit(item.box[2]);
        const y2 = clampUnit(item.box[3]);
        const width = Math.max(0.01, x2 - x1);
        const height = Math.max(0.01, y2 - y1);
        const color = kindColor(item.kind);
        const title = item.personName
          ? `${item.personName} · ${Math.round(item.confidence * 100)}%`
          : `${item.label} · ${Math.round(item.confidence * 100)}%`;

        return (
          <Box
            key={item.key}
            style={{
              layout: {
                position: 'absolute',
                inset: {
                  left: pct(x1 * 100),
                  top: pct(y1 * 100),
                },
                width: pct(width * 100),
                height: pct(height * 100),
              },
              border: { width: 2, color },
              corners: corners(6),
              pointerEvents: 'none',
            }}
          >
            <Box
              style={{
                layout: {
                  position: 'absolute',
                  inset: { top: px(2), left: px(2) },
                  padding: insets(2, 6),
                },
                material: new SolidMaterial(rgba(12, 12, 14, 0.78)),
                corners: corners(5),
                pointerEvents: 'none',
              }}
            >
              <Text
                size={9.5}
                weight={600}
                style={{
                  typography: { color: rgba(255, 255, 255, 0.96) },
                  pointerEvents: 'none',
                }}
              >
                {`${title} · #${item.frameIndex}`}
              </Text>
            </Box>
          </Box>
        );
      })}

      {showTrackChips && map.tracks.length > 0 && (
        <Box
          style={{
            layout: {
              position: 'absolute',
              inset: { left: px(12), bottom: px(12), right: px(12) },
            },
            pointerEvents: onJumpToFrame ? 'auto' : 'none',
          }}
        >
          <Row gapPx={6} wrap>
            {map.tracks.slice(0, 8).map((track) => {
              const displayName = track.personName ?? track.label;
              const chipLabel = `${displayName} · ${formatOffsetLabel(track.bestFrameOffsetMs)}`;
              return (
                <Pressable
                  key={`chip-${track.trackIndex}`}
                  id={`camera-activity-track-${track.trackIndex}`}
                  disabled={!onJumpToFrame}
                  onActivate={() => onJumpToFrame?.(track.bestFrameOffsetMs, track)}
                  style={{
                    layout: { padding: insets(4, 9) },
                    material: new SolidMaterial(rgba(12, 12, 14, 0.74)),
                    border: { width: 1, color: kindColor(track.kind) },
                    corners: corners(99),
                  }}
                >
                  <Text
                    size={10}
                    weight={600}
                    style={{
                      typography: { color: rgba(255, 255, 255, 0.94) },
                      pointerEvents: 'none',
                    }}
                  >
                    {chipLabel}
                  </Text>
                </Pressable>
              );
            })}
          </Row>
        </Box>
      )}
    </Box>
  );
}

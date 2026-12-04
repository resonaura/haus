/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import {
  mediaFrameLayout,
  type MediaSize,
  type MediaCompositionOptions,
} from '../controls/camera/presentation.js';
import { insets, pct, rgba } from '../ir/geometry.js';
import { GradientMaterial } from '../ir/materials.js';
import type { UiStyleSpec } from '../ir/node.js';
import type { HostBounds, HostDataAttrs } from '../renderers/host.js';
import { composeStyles } from '../styles/sheet.js';
import { useHausUi } from './context.js';
import { Box } from './elements.js';

/** Hosts provide a picture and a small ambient texture. Layout, motion and light falloff stay shared. */
export function MediaComposition({
  id,
  dataAttrs,
  size,
  objectFit = 'contain',
  ambilight,
  options,
  style,
  picture,
  ambient,
  onPictureBounds,
}: {
  readonly id?: string;
  readonly dataAttrs?: HostDataAttrs;
  readonly size?: MediaSize;
  readonly objectFit?: 'cover' | 'contain' | 'fill';
  readonly ambilight?: boolean;
  readonly options: MediaCompositionOptions;
  readonly style?: UiStyleSpec;
  readonly picture: (fit: 'cover' | 'contain' | 'fill') => ReactNode;
  readonly ambient?: ReactNode;
  readonly onPictureBounds?: (bounds: HostBounds) => void;
}) {
  const { viewport } = useHausUi();
  const [bounds, setBounds] = useState<MediaSize>({ width: 0, height: 0 });
  const onLayout = useCallback(
    (next: MediaSize) =>
      setBounds((old) => (old.width === next.width && old.height === next.height ? old : next)),
    [],
  );
  const frame = mediaFrameLayout(bounds, size);
  const geometry = `${bounds.width}:${bounds.height}:${size?.width}:${size?.height}`;
  const previousGeometry = useRef(geometry);
  const geometryChanged = previousGeometry.current !== geometry;
  useLayoutEffect(() => {
    previousGeometry.current = geometry;
  }, [geometry]);
  const cover = objectFit === 'cover';
  const durationMs = viewport.reducedMotion ? 0 : (options.fitTransitionMs ?? 260);
  const full = {
    layout: { position: 'absolute', inset: insets(0), width: pct(100), height: pct(100) },
    pointerEvents: 'none',
  } as const;
  // Four stops are preserved by every renderer. The only flat interval is behind the picture.
  const inset = Math.max(0.0001, frame?.inset ?? 0.25);
  const stops = [
    { offset: 0, color: rgba(0, 0, 0, 0.88) },
    { offset: inset, color: rgba(0, 0, 0, 0) },
    { offset: 1 - inset, color: rgba(0, 0, 0, 0) },
    { offset: 1, color: rgba(0, 0, 0, 0.88) },
  ];
  return (
    <Box
      id={id && `${id}-composition`}
      dataAttrs={dataAttrs}
      onLayout={onLayout}
      onBoundsChange={
        onPictureBounds
          ? (rect) => {
              const picture = mediaFrameLayout(rect, size);
              if (!picture || objectFit === 'fill') {
                onPictureBounds(rect);
                return;
              }
              const scale = cover ? picture.coverScale : 1;
              const width = picture.width * scale,
                height = picture.height * scale;
              onPictureBounds({
                x: rect.x + (rect.width - width) / 2,
                y: rect.y + (rect.height - height) / 2,
                width,
                height,
              });
            }
          : undefined
      }
      style={composeStyles(
        {
          layout: { position: 'relative', width: pct(100), height: pct(100), overflow: 'hidden' },
        },
        style,
      )}
    >
      {ambilight && ambient && (
        <Box
          id={id && `${id}-ambient`}
          ariaHidden
          style={full}
          motion={{
            initial: false,
            animate: { opacity: cover ? 0 : 0.78 },
            durationMs,
            ease: 'easeInOut',
          }}
        >
          <Box
            style={full}
            motion={{ initial: false, animate: { scale: 1.12, blur: 42 }, durationMs: 0 }}
          >
            {ambient}
          </Box>
          <Box
            style={{
              ...full,
              material: new GradientMaterial(stops, frame?.horizontalBars ? 90 : 180),
            }}
          />
        </Box>
      )}
      <Box
        id={id && `${id}-frame`}
        style={{ layout: full.layout }}
        motion={{
          initial: false,
          animate: { scale: cover ? (frame?.coverScale ?? 1) : 1, blur: options.loading ? 12 : 0 },
          // Learning a new source's size must not replay the Fill animation during a handoff.
          durationMs: geometryChanged ? 0 : durationMs,
          ease: [0.22, 1, 0.36, 1],
          originX: 0.5,
          originY: 0.5,
        }}
      >
        {picture(frame && objectFit !== 'fill' ? 'contain' : objectFit)}
      </Box>
    </Box>
  );
}

/* @jsxImportSource @gpuix/react */
/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { useLayoutEffect, useRef } from 'react';
import type { ImgInstance } from '@gpuix/react';
import type { HostVideoFrame } from '../renderers/host-media.js';
import { MediaComposition } from '../primitives/composition.js';
import { Box } from '../primitives/elements.js';
import { insets, pct } from '../ir/geometry.js';

export interface NativeFrameHandoff {
  readonly generation: number;
  readonly frame: HostVideoFrame;
  readonly ambient: Uint8Array;
  readonly ambientFormat: 'rgba' | 'bgra';
  readonly ambientWidth: number;
  readonly ambientHeight: number;
  readonly fading: boolean;
}

/** A frozen texture, never a second decoder. Cross-source changes animate alpha alone. */
export function GpuiFrameHandoff({
  handoff,
  fill,
  ambilight,
  durationMs,
}: {
  readonly handoff: NativeFrameHandoff;
  readonly fill: 'cover' | 'contain' | 'fill';
  readonly ambilight?: boolean;
  readonly durationMs: number;
}) {
  const image = useRef<ImgInstance>(null),
    ambient = useRef<ImgInstance>(null);
  useLayoutEffect(() => {
    const { frame } = handoff;
    image.current?.setImagePixels(frame.width, frame.height, frame.pixels, {
      format: frame.format,
    });
    ambient.current?.setImagePixels(handoff.ambientWidth, handoff.ambientHeight, handoff.ambient, {
      format: handoff.ambientFormat,
    });
  }, [
    handoff.frame,
    handoff.ambient,
    handoff.ambientFormat,
    handoff.ambientWidth,
    handoff.ambientHeight,
  ]);
  return (
    <Box
      ariaHidden
      style={{
        layout: { position: 'absolute', inset: insets(0), width: pct(100), height: pct(100) },
        pointerEvents: 'none',
      }}
      motion={{
        initial: false,
        animate: { opacity: handoff.fading ? 0 : 1 },
        durationMs,
        ease: 'easeOut',
      }}
    >
      <MediaComposition
        size={handoff.frame}
        objectFit={fill}
        ambilight={ambilight}
        options={{ fitTransitionMs: 0 }}
        picture={(fit) => (
          <img ref={image} style={{ width: '100%', height: '100%' }} objectFit={fit} />
        )}
        ambient={<img ref={ambient} style={{ width: '100%', height: '100%' }} objectFit="cover" />}
      />
    </Box>
  );
}

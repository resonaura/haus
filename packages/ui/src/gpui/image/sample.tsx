/* @jsxImportSource @gpuix/react */
/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useEffect, useRef, useState } from 'react';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import type { EventPayload, StyleDesc } from '@gpuix/react';
import type { HostImageProps } from '../../renderers/host-media.js';

export function GpuiImage({
  image,
  style,
}: {
  readonly image: HostImageProps;
  readonly style: StyleDesc;
}) {
  const [loaded, setLoaded] = useState<string>();
  const callback = useRef(image.onVisualSample);
  callback.current = image.onVisualSample;
  const sampling = Boolean(image.onVisualSample);
  useEffect(() => {
    if (!sampling || loaded !== image.src) return;
    let active = true;
    void loadImage(image.src)
      .then((decoded) => {
        if (!active) return;
        const scale = Math.min(1, 64 / Math.max(decoded.width, decoded.height));
        const width = Math.max(1, Math.round(decoded.width * scale));
        const height = Math.max(1, Math.round(decoded.height * scale));
        const canvas = createCanvas(width, height);
        const context = canvas.getContext('2d');
        context.drawImage(decoded, 0, 0, width, height);
        const pixels = context.getImageData(0, 0, width, height).data;
        callback.current?.({
          width,
          height,
          sourceWidth: decoded.width,
          sourceHeight: decoded.height,
          pixels: new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength),
          format: 'rgba',
        });
      })
      .catch(() => {
        // Decoding may fail while a camera is offline; preserve unknown/neutral contrast.
        if (active) callback.current?.(null);
      });
    return () => {
      active = false;
    };
  }, [image.src, sampling, loaded]);
  return (
    <img
      testId={image.id}
      src={image.src}
      alt={image.alt}
      role={image.ariaHidden ? 'presentation' : 'img'}
      aria-label={image.ariaHidden ? undefined : image.alt}
      style={style}
      objectFit={image.objectFit ?? 'fill'}
      transitionMs={image.transitionMs}
      onLoad={(event: EventPayload) => {
        if (sampling) setLoaded(image.src);
        if (typeof event.width === 'number' && typeof event.height === 'number')
          image.onLoad?.({ width: event.width, height: event.height });
      }}
    />
  );
}

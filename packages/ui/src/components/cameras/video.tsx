/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { HostVideoProps } from '../../renderers/host-media.js';
import { VideoSurface } from '../../primitives/media.js';
import { useCameraSample } from './chrome/context.js';

export interface CameraVideoProps extends HostVideoProps {
  readonly loading?: boolean;
  readonly mode: 'live' | 'recording';
  readonly fill?: boolean;
}

/** One camera surface contract for DOM decoding and native frames; layout never resizes decoding. */
export function CameraVideo({
  mode,
  fill = false,
  ambilight,
  loading,
  ...video
}: CameraVideoProps) {
  const objectFit = video.objectFit ?? (fill ? 'cover' : 'contain');
  const sample = useCameraSample(video.frameSource ?? video.src, objectFit, Boolean(ambilight));
  return (
    <VideoSurface
      autoPlay
      playsInline
      controls={false}
      preload={mode === 'live' ? 'none' : 'auto'}
      {...video}
      onVisualSample={sample?.sample ?? video.onVisualSample}
      onPictureBounds={sample?.bounds ?? video.onPictureBounds}
      ambilight={ambilight}
      composition={{ fitTransitionMs: 260, loading, ...video.composition }}
      objectFit={objectFit}
    />
  );
}

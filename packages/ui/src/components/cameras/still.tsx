/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { useCallback, useState } from 'react';
import type { MediaSize } from '../../controls/camera/presentation.js';
import { pct } from '../../ir/geometry.js';
import { MediaComposition } from '../../primitives/composition.js';
import { Image } from '../../primitives/media.js';
import type { UiStyleSpec } from '../../ir/node.js';
import { useCameraSample } from './chrome/context.js';

/** Snapshot, live and recording surfaces use the same fit, centring and edge-light policy. */
export function CameraStill({
  id,
  src,
  alt,
  fill = false,
  ambilight = true,
  transitionMs,
  onLoad,
  style,
  contrastActive = true,
}: {
  readonly id?: string;
  readonly src: string;
  readonly alt?: string;
  readonly fill?: boolean;
  readonly ambilight?: boolean;
  readonly transitionMs?: number;
  readonly onLoad?: () => void;
  readonly style?: UiStyleSpec;
  readonly contrastActive?: boolean;
}) {
  const sample = useCameraSample(src, fill ? 'cover' : 'contain', ambilight, contrastActive);
  const [intrinsic, setIntrinsic] = useState<{ src: string; size: MediaSize }>();
  const loaded = useCallback(
    (size: MediaSize) => {
      setIntrinsic((previous) =>
        previous?.src === src &&
        previous.size.width === size.width &&
        previous.size.height === size.height
          ? previous
          : { src, size },
      );
      onLoad?.();
    },
    [src, onLoad],
  );
  const full = { layout: { width: pct(100), height: pct(100) } } as const;
  return (
    <MediaComposition
      id={id}
      size={intrinsic?.src === src ? intrinsic.size : undefined}
      objectFit={fill ? 'cover' : 'contain'}
      ambilight={ambilight}
      options={{ fitTransitionMs: 260 }}
      onPictureBounds={sample?.bounds}
      style={style}
      picture={(fit) => (
        <Image
          id={id}
          src={src}
          alt={alt}
          onLoad={loaded}
          onVisualSample={sample?.sample}
          objectFit={fit}
          transitionMs={transitionMs}
          style={full}
        />
      )}
      ambient={<Image src={src} ariaHidden objectFit="cover" style={full} />}
    />
  );
}

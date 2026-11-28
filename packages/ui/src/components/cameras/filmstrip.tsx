/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { HostCameraFilmstripProps } from '../../renderers/camera/filmstrip.js';
import { useCallback, useRef, useState } from 'react';
import { pct, px, rgba } from '../../ir/geometry.js';
import { GradientMaterial } from '../../ir/materials.js';
import { Box, Text, useHausUi } from '../../primitives/index.js';

export function CameraFilmstrip(props: HostCameraFilmstripProps) {
  const context = useHausUi();
  const [overflow, setOverflow] = useState({ left: false, right: false });
  const previousOverflow = useRef(overflow);
  const onOverflowChange = useCallback(
    (next: typeof overflow) => {
      if (
        previousOverflow.current.left === next.left &&
        previousOverflow.current.right === next.right
      )
        return;
      previousOverflow.current = next;
      setOverflow(next);
      props.onOverflowChange?.(next);
    },
    [props.onOverflowChange],
  );
  const host = context.contentHost.renderCameraFilmstrip ?? context.host.renderCameraFilmstrip;
  return host ? (
    <Box
      style={{
        layout: { position: 'relative', width: pct(100), minWidth: px(0), overflow: 'hidden' },
      }}
    >
      {host({ ...props, onOverflowChange }, context)}
      {(['left', 'right'] as const).map((edge) => (
        <Box
          key={edge}
          id={`camera-history-scroll-shadow-${edge}`}
          ariaHidden
          style={{
            layout: {
              position: 'absolute',
              inset: { top: px(0), bottom: px(0), [edge]: px(0) },
              width: px(24),
            },
            pointerEvents: 'none',
            material: new GradientMaterial(
              [
                { offset: 0, color: rgba(0, 0, 0, 0.7) },
                { offset: 1, color: rgba(0, 0, 0, 0) },
              ],
              edge === 'left' ? 90 : 270,
            ),
          }}
          motion={{
            initial: false,
            animate: { opacity: overflow[edge] ? 1 : 0 },
            durationMs: context.viewport.reducedMotion ? 0 : 160,
          }}
        />
      ))}
    </Box>
  ) : (
    <Text>Recording timeline is unavailable on this host.</Text>
  );
}

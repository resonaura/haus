/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { HostCameraFilmstripProps } from '../../renderers/camera/filmstrip.js';
import { useCallback, useRef, useState } from 'react';
import { pct, px } from '../../ir/geometry.js';
import { EdgeMask } from '../../ir/masks.js';
import { Box, Text, useHausUi } from '../../primitives/index.js';

const EDGE_FADE_PX = 24;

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
        mask: new EdgeMask({ left: EDGE_FADE_PX, right: EDGE_FADE_PX }),
      }}
      motion={{
        initial: false,
        animate: { maskLeft: overflow.left ? 1 : 0, maskRight: overflow.right ? 1 : 0 },
        durationMs: context.viewport.reducedMotion ? 0 : 160,
      }}
    >
      {host({ ...props, appearance: context.globalTheme.mode, onOverflowChange }, context)}
    </Box>
  ) : (
    <Text>Recording timeline is unavailable on this host.</Text>
  );
}

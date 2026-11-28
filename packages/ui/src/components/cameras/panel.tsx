/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { ReactNode } from 'react';
import { insets, pct, px } from '../../ir/geometry.js';
import { cameraPopupSurface } from './surfaces.js';
import type { UiStyleSpec } from '../../ir/node.js';
import { Box, HausScrollArea, Stack, useHausUi } from '../../primitives/index.js';
import { useDialogTransition } from '../../primitives/dialog-motion.js';

export function CameraFloatingPanel({
  open,
  children,
  className,
  style,
}: {
  readonly open: boolean;
  readonly children: ReactNode;
  readonly className?: string;
  readonly style?: UiStyleSpec;
}) {
  const { viewport } = useHausUi();
  const { mounted, closing } = useDialogTransition({
    open,
    reducedMotion: viewport.reducedMotion,
    onClose: () => undefined,
  });
  if (!open && !mounted) return null;
  const exiting = closing && !open;
  return (
    <Box
      semantic="aside"
      ariaHidden={!open}
      inert={!open}
      ariaLabel="Camera settings"
      className={className}
      motion={{
        initial: { opacity: 0, y: -6, scale: 0.98 },
        animate: { opacity: exiting ? 0 : 1, y: exiting ? -4 : 0, scale: exiting ? 0.98 : 1 },
        durationMs: viewport.reducedMotion ? 0 : exiting ? 140 : 210,
        ease: 'easeOut',
        originX: 1,
        originY: 0,
      }}
      style={{
        layout: {
          display: 'flex',
          direction: 'column',
          gap: px(14),
          position: 'absolute',
          inset: { top: px(72), right: px(24), bottom: px(96) },
          width: px(350),
          padding: insets(20),
          overflow: 'hidden',
          minHeight: px(0),
        },
        ...cameraPopupSurface,
        ...style,
        pointerEvents: open ? 'auto' : 'none',
      }}
    >
      <HausScrollArea
        hideScrollBar
        size={0}
        edges={[]}
        style={{ layout: { width: pct(100), flexGrow: 1, flexShrink: 1, minHeight: px(0) } }}
      >
        <Stack
          gapPx={14}
          className="camera-settings-content"
          style={{ layout: { width: pct(100) } }}
        >
          {children}
        </Stack>
      </HausScrollArea>
    </Box>
  );
}

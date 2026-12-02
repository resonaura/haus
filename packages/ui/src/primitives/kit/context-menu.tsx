/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import * as React from 'react';
import { colorToken, corners, insets, px } from '../../ir/geometry.js';
import type { UiStyleSpec } from '../../ir/node.js';
import { createGlassSurfaceMaterial } from '../../tokens/controls.js';
import { useHausUi } from '../context.js';
import { Box } from '../elements.js';
import { GlassRim } from '../glass-rim.js';
import { MenuCardRows, type MenuEntry } from './menu.js';
import { createSpring } from './spring.js';

export interface ContextMenuProps {
  readonly id?: string;
  readonly items: readonly MenuEntry[];
  readonly 'aria-label': string;
  readonly disabled?: boolean;
  readonly className?: string;
  readonly style?: UiStyleSpec;
  readonly onOpenChange?: (open: boolean) => void;
  readonly children?: React.ReactNode;
}

export function ContextMenu({
  id,
  items,
  'aria-label': ariaLabel,
  disabled = false,
  className,
  style,
  onOpenChange,
  children,
}: ContextMenuProps): React.ReactElement {
  const ctx = useHausUi();
  const [open, setOpen] = React.useState(false);
  const [point, setPoint] = React.useState({ x: 80, y: 80 });
  const [morph, setMorph] = React.useState(0);
  const holdTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const touchStartRef = React.useRef({ x: 0, y: 0 });
  const lastPointerRef = React.useRef({ x: 120, y: 120 });

  const updateOpen = React.useCallback(
    (next: boolean) => {
      setOpen(next);
      onOpenChange?.(next);
    },
    [onOpenChange],
  );

  const openAt = React.useCallback(
    (x: number, y: number) => {
      const clampedX = Math.max(8, Math.min(x, ctx.viewport.width - 216));
      const clampedY = Math.max(
        8,
        Math.min(y, ctx.viewport.height - Math.max(120, items.length * 36 + 24)),
      );
      setPoint({ x: clampedX, y: clampedY });
      updateOpen(true);
    },
    [ctx.viewport.height, ctx.viewport.width, items.length, updateOpen],
  );

  React.useEffect(() => {
    if (!open) {
      setMorph(0);
      return undefined;
    }
    const spring = createSpring(
      0,
      600,
      46,
      (v) => setMorph(Number(Math.max(0, Math.min(1, v)).toFixed(3))),
      () => ctx.viewport.reducedMotion,
    );
    spring.set(1);
    const unsub = ctx.host.subscribeEscape?.(() => updateOpen(false));
    return () => {
      spring.stop();
      unsub?.();
    };
  }, [ctx.host, ctx.viewport.reducedMotion, open, updateOpen]);

  const cancelTouchHold = () => {
    if (holdTimerRef.current !== null) {
      clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
  };

  const overlay = open ? (
    <Box
      onBackdropPress={() => updateOpen(false)}
      stopPropagation
      style={{ layout: { position: 'fixed', inset: insets(0), zIndex: 90 } }}
    >
      <Box
        stopPropagation
        style={{
          layout: {
            position: 'fixed',
            inset: { top: px(point.y), left: px(point.x) },
            zIndex: 91,
            overflow: 'hidden',
          },
          material: createGlassSurfaceMaterial(ctx.theme, {
            variant: 'menu',
            rimPreset: 'none',
            reducedTransparency: ctx.viewport.reducedTransparency,
          }),
          corners: corners(20, 'superellipse', 1.4),
          border: { width: 0.5, style: 'solid', color: colorToken('materialEdge') },
          shadows: [{ offsetX: 0, offsetY: 12, blurRadius: 40, color: colorToken('shadow') }],
          opacity: morph,
          transform: { scale: Number((0.86 + 0.14 * morph).toFixed(3)) },
        }}
      >
        <MenuCardRows
          items={items}
          ariaLabel={ariaLabel}
          onClose={() => updateOpen(false)}
          onChoose={(item) => {
            updateOpen(false);
            item.onSelect?.();
          }}
        />
        {!ctx.viewport.reducedTransparency && (
          <GlassRim preset="panel" radiusPx={20} opacity={0.68} />
        )}
      </Box>
    </Box>
  ) : null;

  return (
    <Box
      id={id}
      className={className}
      style={style}
      onPointerDownEvent={(ev) => {
        lastPointerRef.current = { x: ev.clientX, y: ev.clientY };
        cancelTouchHold();
        if (disabled || ev.pointerType !== 'touch') return;
        touchStartRef.current = { x: ev.clientX, y: ev.clientY };
        holdTimerRef.current = setTimeout(() => {
          openAt(touchStartRef.current.x, touchStartRef.current.y);
        }, 500);
      }}
      onPointerMoveEvent={(ev) => {
        lastPointerRef.current = { x: ev.clientX, y: ev.clientY };
        if (
          holdTimerRef.current !== null &&
          Math.hypot(ev.clientX - touchStartRef.current.x, ev.clientY - touchStartRef.current.y) >
            10
        ) {
          cancelTouchHold();
        }
      }}
      onPointerUpEvent={cancelTouchHold}
      onPointerCancel={cancelTouchHold}
      onContextMenu={
        disabled
          ? undefined
          : (ev) => {
              ev.preventDefault();
              openAt(ev.clientX, ev.clientY);
            }
      }
      onSecondaryPress={
        disabled ? undefined : () => openAt(lastPointerRef.current.x, lastPointerRef.current.y)
      }
    >
      {children}
      {overlay ? (ctx.portal ? ctx.portal(overlay) : overlay) : null}
    </Box>
  );
}

export const HausContextMenu = ContextMenu;

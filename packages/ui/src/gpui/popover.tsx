/* @jsxImportSource @gpuix/react */
/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useGpuix, type EventPayload, type PublicInstance, type StyleDesc } from '@gpuix/react';
import { floatingRootStyle } from '@gpuix/react/floating';
import type { UiStyleSpec } from '../ir/node.js';
import type { RenderContext } from '../renderers/contract.js';
import { subscribeGpuiScroll } from './scroll-view.js';
import { styleFor } from './style.js';

export function GpuiPopover({
  id,
  open,
  closing = false,
  placement,
  placementStrategy = 'flip',
  align = 'start',
  onOpenChange,
  onResolvedPlacementChange,
  anchorStyle,
  surfaceStyle,
  trigger,
  children,
  context,
}: {
  readonly id?: string;
  readonly open: boolean;
  readonly closing?: boolean;
  readonly placement: 'top' | 'bottom' | 'left' | 'right';
  readonly placementStrategy?: 'flip' | 'more-space';
  readonly align?: 'start' | 'center' | 'end';
  readonly onOpenChange?: (open: boolean) => void;
  readonly onResolvedPlacementChange?: (placement: 'top' | 'bottom' | 'left' | 'right') => void;
  readonly anchorStyle: UiStyleSpec;
  readonly surfaceStyle: UiStyleSpec;
  readonly trigger: ReactNode;
  readonly children: ReactNode;
  readonly context: RenderContext;
}) {
  const { renderer } = useGpuix();
  const anchorRef = useRef<PublicInstance | null>(null);
  const dialogRef = useRef<PublicInstance | null>(null);
  const anchorDownRef = useRef(false);
  const [resolvedSide, setResolvedSide] = useState<'top' | 'bottom' | 'left' | 'right'>(placement);
  const resolvedPlacementRef = useRef(onResolvedPlacementChange);
  resolvedPlacementRef.current = onResolvedPlacementChange;
  const lastReportedRef = useRef<'top' | 'bottom' | 'left' | 'right' | null>(null);

  const computePlacement = useCallback((): 'top' | 'bottom' | 'left' | 'right' => {
    const anchorId = anchorRef.current?.id;
    const bounds = anchorId !== undefined ? renderer?.getElementBounds?.(anchorId) : undefined;
    if (!bounds || (bounds.width === 0 && bounds.height === 0)) return placement;
    const vw = context.viewport.width;
    const vh = context.viewport.height;
    const spaceAbove = Math.max(0, bounds.y - 16);
    const spaceBelow = Math.max(0, vh - (bounds.y + bounds.height) - 16);
    const spaceLeft = Math.max(0, bounds.x - 16);
    const spaceRight = Math.max(0, vw - (bounds.x + bounds.width) - 16);
    if (placementStrategy === 'more-space') {
      return placement === 'top' || placement === 'bottom'
        ? spaceAbove > spaceBelow
          ? 'top'
          : 'bottom'
        : spaceLeft > spaceRight
          ? 'left'
          : 'right';
    }
    const dialogId = dialogRef.current?.id;
    const dialogBounds =
      dialogId !== undefined ? renderer?.getElementBounds?.(dialogId) : undefined;
    if (!dialogBounds) return placement;
    if (placement === 'bottom' && dialogBounds.height > spaceBelow && spaceAbove > spaceBelow) {
      return 'top';
    }
    if (placement === 'top' && dialogBounds.height > spaceAbove && spaceBelow > spaceAbove) {
      return 'bottom';
    }
    return placement;
  }, [placement, placementStrategy, renderer, context.viewport.width, context.viewport.height]);

  const syncPlacement = useCallback(() => {
    if (!open) return;
    const next = computePlacement();
    setResolvedSide((prev) => (prev === next ? prev : next));
    if (lastReportedRef.current !== next) {
      lastReportedRef.current = next;
      resolvedPlacementRef.current?.(next);
    }
  }, [open, computePlacement]);

  const effectiveSide = open ? computePlacement() : resolvedSide;

  useLayoutEffect(() => {
    if (!open) {
      lastReportedRef.current = null;
      setResolvedSide(placement);
      return;
    }
    syncPlacement();
  }, [open, placement, syncPlacement]);

  useEffect(() => {
    if (!open) return undefined;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsubscribe = subscribeGpuiScroll(() => {
      syncPlacement();
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        syncPlacement();
      }, 16);
    });
    return () => {
      unsubscribe();
      if (timer !== null) clearTimeout(timer);
    };
  }, [open, syncPlacement]);

  const {
    position: _position,
    top: _top,
    right: _right,
    bottom: _bottom,
    left: _left,
    marginTop: _marginTop,
    marginRight: _marginRight,
    marginBottom: _marginBottom,
    marginLeft: _marginLeft,
    opacity,
    ...innerStyle
  } = styleFor(surfaceStyle, context);

  // Explicit `transparent` background opts out of `AnchoredElement`'s `#1A1A1A`
  // opaque backing so Liquid Glass surfaces sample the real backdrop underneath.
  const anchoredStyle: StyleDesc = {
    backgroundColor: 'transparent',
    ...(opacity !== undefined ? { opacity } : {}),
    ...(innerStyle.visibility !== undefined ? { visibility: innerStyle.visibility } : {}),
    ...(innerStyle.pointerEvents !== undefined ? { pointerEvents: innerStyle.pointerEvents } : {}),
    ...(innerStyle.borderRadius !== undefined ? { borderRadius: innerStyle.borderRadius } : {}),
    ...(innerStyle.borderTopLeftRadius !== undefined
      ? { borderTopLeftRadius: innerStyle.borderTopLeftRadius }
      : {}),
    ...(innerStyle.borderTopRightRadius !== undefined
      ? { borderTopRightRadius: innerStyle.borderTopRightRadius }
      : {}),
    ...(innerStyle.borderBottomRightRadius !== undefined
      ? { borderBottomRightRadius: innerStyle.borderBottomRightRadius }
      : {}),
    ...(innerStyle.borderBottomLeftRadius !== undefined
      ? { borderBottomLeftRadius: innerStyle.borderBottomLeftRadius }
      : {}),
    ...(innerStyle.cornerSmoothing !== undefined
      ? { cornerSmoothing: innerStyle.cornerSmoothing }
      : {}),
  };

  const isPointInAnchor = (x: unknown, y: unknown): boolean => {
    const anchorId = anchorRef.current?.id;
    if (anchorId === undefined || typeof x !== 'number' || typeof y !== 'number') return false;
    const bounds = renderer?.getElementBounds?.(anchorId);
    if (!bounds) return false;
    return (
      x >= bounds.x &&
      x <= bounds.x + bounds.width &&
      y >= bounds.y &&
      y <= bounds.y + bounds.height
    );
  };

  return (
    <div
      ref={anchorRef}
      onLayout={open ? syncPlacement : undefined}
      onMouseDown={() => {
        if (!open) return;
        anchorDownRef.current = true;
        queueMicrotask(() => {
          anchorDownRef.current = false;
        });
      }}
      style={floatingRootStyle(styleFor(anchorStyle, context))}
    >
      {trigger}
      {open && (
        <anchored
          side={effectiveSide}
          align={align}
          gap={8}
          offset={{ x: 0, y: 0 }}
          fit="snap"
          snapMargin={8}
          deferred
          priority={1}
          occlude={!closing && innerStyle.pointerEvents !== 'none'}
          style={anchoredStyle}
        >
          <div
            ref={dialogRef}
            testId={id}
            role="dialog"
            onLayout={placementStrategy === 'flip' ? syncPlacement : undefined}
            onMouseDownOutside={(event: EventPayload) => {
              if (closing) return;
              if (anchorDownRef.current) {
                anchorDownRef.current = false;
                return;
              }
              if (isPointInAnchor(event.x, event.y)) return;
              onOpenChange?.(false);
            }}
            style={innerStyle}
          >
            {children}
          </div>
        </anchored>
      )}
    </div>
  );
}

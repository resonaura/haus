/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import * as React from 'react';
import type { RenderContext } from './contract.js';
import type { HostPopoverProps } from './host.js';
import { compileStyleToReactCss } from './react-dom.js';
import { useDomShaderBackdrop } from './shader/manager.js';

export interface PopoverRect {
  readonly top: number;
  readonly left: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

const DEFAULT_GAP = 8;
const DEFAULT_VIEWPORT_PADDING = 8;
const MIN_POPOVER_Z_INDEX = 1100;

function alignedCoordinate(
  anchorStart: number,
  anchorSize: number,
  surfaceSize: number,
  align: 'start' | 'center' | 'end',
): number {
  if (align === 'center') return anchorStart + (anchorSize - surfaceSize) / 2;
  if (align === 'end') return anchorStart + anchorSize - surfaceSize;
  return anchorStart;
}

/** Computes viewport-clamped `position: fixed` coordinates for a portaled DOM popover. */
export function computePopoverPosition({
  anchor,
  surface,
  viewport,
  placement,
  placementStrategy = 'flip',
  align = 'start',
  gap = DEFAULT_GAP,
  padding = DEFAULT_VIEWPORT_PADDING,
}: {
  readonly anchor: PopoverRect;
  readonly surface: { readonly width: number; readonly height: number };
  readonly viewport: { readonly width: number; readonly height: number };
  readonly placement: 'top' | 'bottom' | 'left' | 'right';
  readonly placementStrategy?: 'flip' | 'more-space';
  readonly align?: 'start' | 'center' | 'end';
  readonly gap?: number;
  readonly padding?: number;
}): {
  readonly top: number;
  readonly left: number;
  readonly placement: 'top' | 'bottom' | 'left' | 'right';
} {
  const spaceAbove = anchor.top - padding - gap;
  const spaceBelow = viewport.height - anchor.bottom - padding - gap;
  const spaceLeft = anchor.left - padding - gap;
  const spaceRight = viewport.width - anchor.right - padding - gap;

  let resolved = placement;
  if (placementStrategy === 'more-space') {
    if (placement === 'bottom' || placement === 'top') {
      resolved = spaceAbove > spaceBelow ? 'top' : 'bottom';
    } else {
      resolved = spaceLeft > spaceRight ? 'left' : 'right';
    }
  } else if (placement === 'bottom' && surface.height > spaceBelow && spaceAbove > spaceBelow) {
    resolved = 'top';
  } else if (placement === 'top' && surface.height > spaceAbove && spaceBelow > spaceAbove) {
    resolved = 'bottom';
  } else if (placement === 'right' && surface.width > spaceRight && spaceLeft > spaceRight) {
    resolved = 'left';
  } else if (placement === 'left' && surface.width > spaceLeft && spaceRight > spaceLeft) {
    resolved = 'right';
  }

  let rawLeft: number;
  let rawTop: number;
  if (resolved === 'top') {
    rawTop = anchor.top - gap - surface.height;
    rawLeft = alignedCoordinate(anchor.left, anchor.width, surface.width, align);
  } else if (resolved === 'bottom') {
    rawTop = anchor.bottom + gap;
    rawLeft = alignedCoordinate(anchor.left, anchor.width, surface.width, align);
  } else if (resolved === 'left') {
    rawLeft = anchor.left - gap - surface.width;
    rawTop = alignedCoordinate(anchor.top, anchor.height, surface.height, align);
  } else {
    rawLeft = anchor.right + gap;
    rawTop = alignedCoordinate(anchor.top, anchor.height, surface.height, align);
  }

  const maxLeft = Math.max(padding, viewport.width - surface.width - padding);
  const maxTop = Math.max(padding, viewport.height - surface.height - padding);
  return {
    left: Math.round(Math.min(maxLeft, Math.max(padding, rawLeft))),
    top: Math.round(Math.min(maxTop, Math.max(padding, rawTop))),
    placement: resolved,
  };
}

function placementTransformOrigin(
  resolvedPlacement: 'top' | 'bottom' | 'left' | 'right',
  align: 'start' | 'center' | 'end',
): string {
  const cross = align === 'start' ? '0%' : align === 'end' ? '100%' : '50%';
  if (resolvedPlacement === 'top') return `${cross} 100%`;
  if (resolvedPlacement === 'bottom') return `${cross} 0%`;
  if (resolvedPlacement === 'left') return `100% ${cross}`;
  return `0% ${cross}`;
}

/** Browser / Electron portal-backed popover that avoids ancestor backdrop-filter trapping. */
export function DomPopover({
  props,
  context,
}: {
  readonly props: HostPopoverProps;
  readonly context: RenderContext;
}): React.ReactElement {
  const anchorRef = React.useRef<HTMLDivElement>(null);
  const surfaceRef = React.useRef<HTMLDivElement>(null);
  const [coords, setCoords] = React.useState<{
    readonly top: number;
    readonly left: number;
    readonly placement: 'top' | 'bottom' | 'left' | 'right';
  } | null>(null);

  const {
    open,
    closing = false,
    placement,
    placementStrategy = 'flip',
    align = 'start',
    onOpenChange,
    portal,
  } = props;
  const resolvedPlacementRef = React.useRef(props.onResolvedPlacementChange);
  resolvedPlacementRef.current = props.onResolvedPlacementChange;
  const lastReportedPlacementRef = React.useRef<'top' | 'bottom' | 'left' | 'right' | null>(null);

  React.useLayoutEffect(() => {
    if (!open) {
      setCoords(null);
      lastReportedPlacementRef.current = null;
      return undefined;
    }
    const updatePosition = () => {
      const anchorEl = anchorRef.current;
      const surfaceEl = surfaceRef.current;
      if (!anchorEl || !surfaceEl || typeof window === 'undefined') return;
      const surfaceRect = surfaceEl.getBoundingClientRect();
      const next = computePopoverPosition({
        anchor: anchorEl.getBoundingClientRect(),
        surface: {
          width: surfaceEl.offsetWidth || surfaceRect.width,
          height: surfaceEl.offsetHeight || surfaceRect.height,
        },
        viewport: { width: window.innerWidth, height: window.innerHeight },
        placement,
        placementStrategy,
        align,
      });
      if (lastReportedPlacementRef.current !== next.placement) {
        lastReportedPlacementRef.current = next.placement;
        resolvedPlacementRef.current?.(next.placement);
      }
      setCoords((prev) =>
        prev &&
        prev.top === next.top &&
        prev.left === next.left &&
        prev.placement === next.placement
          ? prev
          : { top: next.top, left: next.left, placement: next.placement },
      );
    };

    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    window.visualViewport?.addEventListener('scroll', updatePosition);
    window.visualViewport?.addEventListener('resize', updatePosition);
    let ro: ResizeObserver | undefined;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(updatePosition);
      if (anchorRef.current) ro.observe(anchorRef.current);
      if (surfaceRef.current) ro.observe(surfaceRef.current);
    }
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
      window.visualViewport?.removeEventListener('scroll', updatePosition);
      window.visualViewport?.removeEventListener('resize', updatePosition);
      ro?.disconnect();
    };
  }, [open, placement, placementStrategy, align]);

  React.useEffect(() => {
    if (!open || closing || typeof document === 'undefined') return undefined;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (surfaceRef.current?.contains(target) || anchorRef.current?.contains(target)) return;
      onOpenChange(false);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, [open, closing, onOpenChange]);

  const { style: anchorCss } = compileStyleToReactCss(props.anchorStyle, context);
  const {
    style: rawSurfaceCss,
    shaderId: surfaceShaderId,
    shaderBackdrop: surfaceShaderBackdrop,
  } = compileStyleToReactCss(props.surfaceStyle, context);
  useDomShaderBackdrop(surfaceRef, open && coords !== null ? surfaceShaderBackdrop : undefined);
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
    ...cleanSurfaceCss
  } = rawSurfaceCss;
  const parsedZIndex =
    typeof cleanSurfaceCss.zIndex === 'number'
      ? cleanSurfaceCss.zIndex
      : Number(cleanSurfaceCss.zIndex) || 0;
  const resolvedPlacement = coords?.placement ?? placement;
  const transformOrigin =
    cleanSurfaceCss.transformOrigin ?? placementTransformOrigin(resolvedPlacement, align);

  const surfaceElement = open ? (
    <div
      ref={surfaceRef}
      id={props.id}
      role="dialog"
      className={props.className}
      data-haus-kind="popover"
      data-placement={resolvedPlacement}
      data-closing={closing ? 'true' : undefined}
      data-haus-shader={surfaceShaderId}
      style={{
        ...cleanSurfaceCss,
        transformOrigin,
        position: 'fixed',
        top: coords?.top ?? 0,
        left: coords?.left ?? 0,
        zIndex: Math.max(parsedZIndex, MIN_POPOVER_Z_INDEX),
        ...(coords === null && typeof window !== 'undefined' ? { visibility: 'hidden' } : {}),
      }}
    >
      {props.children}
    </div>
  ) : null;

  return (
    <div ref={anchorRef} data-haus-kind="popover-anchor" style={anchorCss}>
      {props.trigger}
      {surfaceElement ? (portal ? portal(surfaceElement) : surfaceElement) : null}
    </div>
  );
}

/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import * as React from 'react';
import { colorToken, corners, insets, pct, px, transparentColor } from '../../ir/geometry.js';
import { SolidMaterial } from '../../ir/materials.js';
import type { UiStyleSpec } from '../../ir/node.js';
import type { HostMotionLayerHandle, HostSurfacePointerEvent } from '../../renderers/host.js';
import { DEFAULT_SCROLL_SHADOW_SIZE_PX } from '../../renderers/scroll-shadow.js';
import { composeStyles } from '../../styles/sheet.js';
import { createGlassSurfaceMaterial } from '../../tokens/controls.js';
import { useHausUi } from '../context.js';
import { Box, Heading, Pressable, Row, ScrollView, VectorGraphic } from '../elements.js';
import { GlassRim } from '../glass-rim.js';
import { Button } from './button.js';
import { GlassWithinContext, nowMs, useControllable } from './controllable.js';
import { createSpring, type Spring } from './spring.js';

export type SheetSnapPoint = number | string;

export interface SheetProps {
  readonly id?: string;
  readonly open?: boolean;
  readonly defaultOpen?: boolean;
  readonly snapPoints?: readonly SheetSnapPoint[];
  readonly activeSnapPoint?: SheetSnapPoint | null;
  readonly setActiveSnapPoint?: (snapPoint: SheetSnapPoint | null) => void;
  readonly dismissible?: boolean;
  readonly fadeFromIndex?: number;
  readonly handle?: boolean;
  readonly fullWidth?: boolean;
  readonly title?: React.ReactNode;
  readonly closeButton?: boolean;
  readonly action?: React.ReactNode;
  readonly 'aria-label'?: string;
  readonly className?: string;
  readonly style?: UiStyleSpec;
  readonly onOpenChange?: (open: boolean) => void;
  readonly children?: React.ReactNode;
}

const SETTLE_SPRING = [380, 39] as const;
const THROWN_SPRING = [380, 31] as const;
const CLOSE_SHARE = 0.25;
const FLICK_SPEED = 0.4;
const DRAG_SLOP = 4;
const SHEET_CLOSE_PATHS = [{ d: 'M3.5 3.5l9 9M12.5 3.5l-9 9' }] as const;

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));
export const rubberBand = (past: number, room: number): number =>
  past === 0
    ? 0
    : Math.sign(past) * (1 - 1 / ((Math.abs(past) * 0.55) / Math.max(1, room) + 1)) * room;

function resolveSnapHeightPx(point: SheetSnapPoint, viewportHeight: number): number {
  if (typeof point === 'number') {
    return point <= 1 ? point * viewportHeight : point;
  }
  const parsed = Number.parseFloat(point);
  return Number.isFinite(parsed) ? parsed : viewportHeight * 0.5;
}

/**
 * Bottom Liquid Glass sheet with spring snap points, velocity flick transitions,
 * rubber-band overdrag, and proportional scrim dimming.
 */
export function Sheet({
  id,
  open: controlled,
  defaultOpen = false,
  snapPoints,
  activeSnapPoint,
  setActiveSnapPoint,
  dismissible = true,
  fadeFromIndex,
  handle = true,
  fullWidth = false,
  title,
  closeButton = false,
  action,
  'aria-label': ariaLabel,
  className,
  style,
  onOpenChange,
  children,
}: SheetProps): React.ReactElement | null {
  const ctx = useHausUi();
  const autoId = React.useId();
  const baseId = id ?? autoId;
  const [open, setOpen] = useControllable(controlled, defaultOpen, onOpenChange);
  const [shown, setShown] = React.useState(open);
  if (open && !shown) setShown(true);

  const [measuredHeight, setMeasuredHeight] = React.useState(380);
  const vh = ctx.viewport.height || 840;

  const snapHeights = React.useMemo(() => {
    if (!snapPoints || snapPoints.length === 0) return [measuredHeight];
    return snapPoints.map((pt) => Math.max(120, Math.min(vh - 24, resolveSnapHeightPx(pt, vh))));
  }, [measuredHeight, snapPoints, vh]);

  const maxSnapHeight = Math.max(...snapHeights);
  const rests = React.useMemo(
    () => snapHeights.map((h) => Math.max(0, maxSnapHeight - h)),
    [maxSnapHeight, snapHeights],
  );
  const closedOffset = maxSnapHeight + 48;

  const controlledSnapIdx =
    snapPoints && activeSnapPoint != null ? snapPoints.indexOf(activeSnapPoint) : -1;
  const [snapIdx, setSnapIdx] = React.useState(0);
  const activeIdx = Math.min(
    rests.length - 1,
    Math.max(0, controlledSnapIdx >= 0 ? controlledSnapIdx : snapIdx),
  );

  const initialY = open ? (rests[activeIdx] ?? 0) : closedOffset;
  const sheetLayerRef = React.useRef<HostMotionLayerHandle | null>(null);
  const scrimLayerRef = React.useRef<HostMotionLayerHandle | null>(null);
  const yRef = React.useRef(initialY);
  const springRef = React.useRef<Spring | null>(null);
  const reducedRef = React.useRef(ctx.viewport.reducedMotion);
  reducedRef.current = ctx.viewport.reducedMotion;
  const leavingRef = React.useRef(false);

  const fadeIdx = Math.min(fadeFromIndex ?? rests.length - 1, rests.length - 1);
  const [clearAt, dimAt] =
    fadeIdx > 0 ? [rests[fadeIdx - 1]!, rests[fadeIdx]!] : [closedOffset, rests[0]!];
  const fadeRangeRef = React.useRef({ clearAt, dimAt });
  fadeRangeRef.current = { clearAt, dimAt };

  const dragRef = React.useRef<{
    id: number;
    startY: number;
    fromY: number;
    claimed: boolean;
    trail: Array<readonly [number, number]>;
  } | null>(null);

  React.useEffect(() => {
    if (!shown) return undefined;
    const spring = createSpring(
      closedOffset,
      SETTLE_SPRING[0],
      SETTLE_SPRING[1],
      (val) => {
        yRef.current = val;
        const { clearAt: ca, dimAt: da } = fadeRangeRef.current;
        const alpha = clamp01((ca - val) / Math.max(1, ca - da));
        sheetLayerRef.current?.set({ y: val });
        scrimLayerRef.current?.set({ opacity: alpha });
        if (leavingRef.current && val >= closedOffset - 8) {
          setShown(false);
        }
      },
      () => reducedRef.current,
    );
    springRef.current = spring;
    return () => {
      springRef.current = null;
      spring.stop();
    };
  }, [closedOffset, shown]);

  React.useEffect(() => {
    if (!shown || dragRef.current?.claimed) return;
    leavingRef.current = !open;
    const target = open ? (rests[activeIdx] ?? 0) : closedOffset;
    springRef.current?.tune(SETTLE_SPRING[0], SETTLE_SPRING[1]);
    springRef.current?.set(target);
  }, [activeIdx, closedOffset, open, rests, shown]);

  React.useEffect(() => {
    if (!shown || !open || !dismissible) return undefined;
    return ctx.host.subscribeEscape?.(() => setOpen(false));
  }, [ctx.host, dismissible, open, setOpen, shown]);

  if (!shown) return null;

  const initScrimAlpha = clamp01((clearAt - yRef.current) / Math.max(1, clearAt - dimAt));

  const cycleSnap = () => {
    if (rests.length < 2) return;
    const next = (activeIdx + 1) % rests.length;
    setSnapIdx(next);
    setActiveSnapPoint?.(snapPoints?.[next] ?? null);
    springRef.current?.tune(SETTLE_SPRING[0], SETTLE_SPRING[1]);
    springRef.current?.set(rests[next]!);
  };

  const onPointerDownEvent = (ev: HostSurfacePointerEvent) => {
    if (ev.button !== 0 || dragRef.current) return;
    dragRef.current = {
      id: ev.pointerId,
      startY: ev.clientY,
      fromY: yRef.current,
      claimed: false,
      trail: [[nowMs(), ev.clientY]],
    };
  };

  const onPointerMoveEvent = (ev: HostSurfacePointerEvent) => {
    const g = dragRef.current;
    if (!g || ev.pointerId !== g.id) return;
    const dy = ev.clientY - g.startY;
    if (!g.claimed) {
      if (Math.abs(dy) < DRAG_SLOP) return;
      g.claimed = true;
      g.startY += Math.sign(dy) * DRAG_SLOP;
      g.fromY = yRef.current;
      ev.setPointerCapture();
    }
    const topRest = rests[rests.length - 1] ?? 0;
    const lowRest = rests[0] ?? 0;
    let next = g.fromY + (ev.clientY - g.startY);
    if (next < topRest) next = topRest - rubberBand(topRest - next, maxSnapHeight);
    else if (!dismissible && next > lowRest) {
      next = lowRest + rubberBand(next - lowRest, maxSnapHeight);
    }
    g.trail.push([nowMs(), ev.clientY]);
    if (g.trail.length > 6) g.trail.shift();
    springRef.current?.set(next, true);
  };

  const onPointerUpEvent = (ev: HostSurfacePointerEvent) => {
    const g = dragRef.current;
    if (!g || ev.pointerId !== g.id) return;
    if (ev.hasPointerCapture()) ev.releasePointerCapture();
    dragRef.current = null;
    if (!g.claimed) return;

    const now = nowMs();
    const recent = g.trail.filter(([t]) => now - t <= 100);
    const first = recent[0];
    const last = recent[recent.length - 1];
    const speed =
      first && last && last[0] > first[0] ? (last[1] - first[1]) / (last[0] - first[0]) : 0;

    const curY = yRef.current;
    const lowRest = rests[0] ?? 0;
    let targetStop: number | 'closed';
    if (Math.abs(speed) > FLICK_SPEED) {
      const indices = rests.map((_, i) => i);
      const next =
        speed > 0
          ? indices.filter((i) => rests[i]! > curY + 1).pop()
          : indices.find((i) => rests[i]! < curY - 1);
      targetStop = next ?? (speed < 0 ? rests.length - 1 : dismissible ? 'closed' : 0);
    } else {
      targetStop = rests.reduce(
        (best, place, i) => (Math.abs(place - curY) < Math.abs(rests[best]! - curY) ? i : best),
        0,
      );
      if (dismissible && curY - lowRest > CLOSE_SHARE * (closedOffset - lowRest)) {
        targetStop = 'closed';
      }
    }

    if (targetStop === 'closed') {
      leavingRef.current = true;
      springRef.current?.tune(THROWN_SPRING[0], THROWN_SPRING[1]);
      springRef.current?.set(closedOffset, false, speed * 1000);
      setOpen(false);
      return;
    }

    setSnapIdx(targetStop);
    if (targetStop !== activeIdx) setActiveSnapPoint?.(snapPoints?.[targetStop] ?? null);
    springRef.current?.tune(THROWN_SPRING[0], THROWN_SPRING[1]);
    springRef.current?.set(rests[targetStop]!, false, speed * 1000);
  };

  const sheetNode = (
    <Box
      style={{
        layout: {
          position: 'fixed',
          inset: insets(0),
          zIndex: 82,
          display: 'flex',
          direction: 'column',
          alignItems: 'center',
          justifyContent: 'end',
          padding: fullWidth ? insets(0) : insets(12),
        },
      }}
      onBackdropPress={() => {
        if (dismissible && open) setOpen(false);
      }}
      stopPropagation
    >
      <Box
        ariaHidden
        motionLayer={{ opacity: initScrimAlpha }}
        motionLayerRef={scrimLayerRef}
        style={{
          layout: { position: 'absolute', inset: insets(0) },
          material: new SolidMaterial(colorToken('backdrop', 0.46)),
          pointerEvents: 'none',
        }}
      />
      <GlassWithinContext.Provider value={true}>
        <Box
          id={baseId}
          role="dialog"
          ariaModal
          ariaLabel={ariaLabel}
          ariaLabelledBy={ariaLabel == null && title != null ? `${baseId}-title` : undefined}
          className={className}
          motionLayer={{ y: yRef.current }}
          motionLayerRef={sheetLayerRef}
          stopPropagation
          onLayout={(sz) => {
            if (!snapPoints?.length && sz.height > 80 && Math.abs(sz.height - measuredHeight) > 2) {
              setMeasuredHeight(sz.height);
            }
          }}
          onPointerDownEvent={onPointerDownEvent}
          onPointerMoveEvent={onPointerMoveEvent}
          onPointerUpEvent={onPointerUpEvent}
          onPointerCancel={() => {
            dragRef.current = null;
            springRef.current?.set(rests[activeIdx] ?? 0);
          }}
          style={composeStyles(
            {
              layout: {
                position: 'relative',
                zIndex: 0,
                display: 'flex',
                direction: 'column',
                width: pct(100),
                ...(fullWidth ? {} : { maxWidth: px(520) }),
                ...(snapPoints?.length ? { height: px(maxSnapHeight) } : { maxHeight: pct(90) }),
                overflow: 'hidden',
              },
              corners: fullWidth
                ? {
                    topLeft: 32,
                    topRight: 32,
                    bottomLeft: 0,
                    bottomRight: 0,
                    shape: 'superellipse',
                    exponent: 1.4,
                  }
                : corners(32, 'superellipse', 1.4),
              border: { width: 0.5, style: 'solid', color: colorToken('materialEdge') },
              shadows: [{ offsetX: 0, offsetY: -8, blurRadius: 42, color: colorToken('shadow') }],
            },
            style,
          )}
        >
          <Box
            ariaHidden
            style={{
              layout: { position: 'absolute', inset: insets(0), zIndex: -1, overflow: 'hidden' },
              corners:
                style?.corners ??
                (fullWidth
                  ? {
                      topLeft: 32,
                      topRight: 32,
                      bottomLeft: 0,
                      bottomRight: 0,
                      shape: 'superellipse',
                      exponent: 1.4,
                    }
                  : corners(32, 'superellipse', 1.4)),
              material: createGlassSurfaceMaterial(ctx.theme, {
                variant: 'regular',
                rimPreset: 'none',
                reducedTransparency: ctx.viewport.reducedTransparency,
              }),
              pointerEvents: 'none',
            }}
          />
          {handle && (
            <Row
              justify="center"
              style={{ layout: { padding: insets(8, 0, 4, 0), flexShrink: 0 } }}
            >
              {rests.length > 1 ? (
                <Pressable
                  ariaLabel="Resize"
                  onActivate={cycleSnap}
                  style={{
                    layout: { width: px(36), height: px(5), padding: insets(0) },
                    material: new SolidMaterial(colorToken('textMuted', 0.45)),
                    corners: corners(999, 'round'),
                    border: { width: 0, style: 'none', color: transparentColor },
                    cursor: 'pointer',
                  }}
                />
              ) : (
                <Box
                  ariaHidden
                  style={{
                    layout: { width: px(36), height: px(5) },
                    material: new SolidMaterial(colorToken('textMuted', 0.45)),
                    corners: corners(999, 'round'),
                  }}
                />
              )}
            </Row>
          )}
          {(title != null || closeButton || action != null) && (
            <Row
              justify="between"
              align="center"
              gapPx={12}
              style={{ layout: { padding: insets(8, 18, 10, 18), flexShrink: 0 } }}
            >
              {action != null && closeButton ? (
                <Button
                  aria-label="Close"
                  size="md"
                  icon={
                    <VectorGraphic
                      viewWidth={16}
                      viewHeight={16}
                      width={15}
                      height={15}
                      stroke="currentColor"
                      strokeWidth={1.75}
                      strokeLinecap="round"
                      paths={SHEET_CLOSE_PATHS}
                      ariaHidden
                    />
                  }
                  onClick={() => setOpen(false)}
                />
              ) : null}
              {title != null ? (
                <Heading id={`${baseId}-title`} level={2} size={16.5} weight={600}>
                  {title}
                </Heading>
              ) : (
                <Box />
              )}
              {action != null ? (
                <Box>{action}</Box>
              ) : closeButton ? (
                <Button
                  aria-label="Close"
                  size="md"
                  icon={
                    <VectorGraphic
                      viewWidth={16}
                      viewHeight={16}
                      width={15}
                      height={15}
                      stroke="currentColor"
                      strokeWidth={1.75}
                      strokeLinecap="round"
                      paths={SHEET_CLOSE_PATHS}
                      ariaHidden
                    />
                  }
                  onClick={() => setOpen(false)}
                />
              ) : null}
            </Row>
          )}
          <ScrollView
            orientation="vertical"
            shadowSizePx={DEFAULT_SCROLL_SHADOW_SIZE_PX}
            style={{
              layout: {
                display: 'flex',
                direction: 'column',
                flexGrow: 1,
                flexShrink: 1,
                minHeight: px(0),
                padding: insets(8, 20, 20, 20),
              },
            }}
          >
            {children}
          </ScrollView>
          {!ctx.viewport.reducedTransparency && (
            <GlassRim preset="panel" radiusPx={32} opacity={0.72} />
          )}
        </Box>
      </GlassWithinContext.Provider>
    </Box>
  );

  return <>{ctx.portal ? ctx.portal(sheetNode) : sheetNode}</>;
}

export const HausSheet = Sheet;

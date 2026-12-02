/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import * as React from 'react';
import type {
  HostKeyEvent,
  HostMotionLayerHandle,
  HostSurfacePointerEvent,
  ImperativeLayerValues,
} from '../../renderers/host.js';
import { nowMs } from './controllable.js';
import { useLensController, type LensController } from './lens-overlay.js';
import { createSpring, scheduleAfterSpringTick, type Spring } from './spring.js';

export interface LensRailSlot {
  readonly left: number;
  readonly width: number;
}

const REST_SPRINGS = [1024, 58.9, 676, 47.8] as const;
const DRAG_SPRINGS = [2500, 94, 576, 44.2] as const;
const NAV_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'Home', 'End']);
const clamp = (val: number, min: number, max: number): number => Math.min(max, Math.max(min, val));

export interface SlidingLensRailOptions {
  readonly slots: readonly LensRailSlot[];
  readonly measured: boolean;
  readonly selectedIndex: number;
  readonly pillHeight: number;
  readonly thumbInset?: number;
  readonly padLeft?: number;
  readonly baseLeft?: number;
  readonly baseTop?: number;
  readonly lensOffsetLeft?: number | (() => number);
  readonly lensOffsetTop?: number;
  readonly growX: number;
  readonly growY: number;
  readonly reducedMotion: boolean;
  readonly isDisabledAt?: (index: number) => boolean;
  /** Commits selection and returns the settled slot index (`false` if declined). */
  readonly onCommit: (index: number, viaDrag: boolean) => number | false;
}

export interface SlidingLensRailResult {
  readonly shown: boolean;
  readonly dragging: boolean;
  readonly initialPillLayer: ImperativeLayerValues;
  readonly pillLayerRef: React.RefObject<HostMotionLayerHandle | null>;
  readonly lensController: LensController;
  readonly shouldIgnoreActivate: () => boolean;
  readonly activateSlot: (index: number) => void;
  readonly syncLensPosition: () => void;
  readonly onPointerDownEvent: (event: HostSurfacePointerEvent) => void;
  readonly onPointerMoveEvent: (event: HostSurfacePointerEvent) => void;
  readonly onPointerUpEvent: (event: HostSurfacePointerEvent) => void;
  readonly onPointerCancel: () => void;
  readonly handleKeyDown: (index: number, event: HostKeyEvent) => void;
}

/**
 * Shared spring-sliding selection & press-lift lens rail engine.
 * Positions both the resting pill and `<LensOverlay>` via untransformed layout
 * `(left, top, width, height, opacity)` coordinates with ZERO React re-renders
 * on the parent rail during press, drag, or settle.
 */
export function useSlidingLensRail({
  slots,
  measured,
  selectedIndex,
  pillHeight,
  thumbInset = 0,
  padLeft = 0,
  baseLeft = 0,
  baseTop = 0,
  lensOffsetLeft,
  lensOffsetTop,
  growX,
  growY,
  reducedMotion,
  isDisabledAt,
  onCommit,
}: SlidingLensRailOptions): SlidingLensRailResult {
  const initialSlot = selectedIndex >= 0 ? slots[selectedIndex] : undefined;
  const initialX = initialSlot?.left ?? 0;
  const initialWidth = Math.max(12, (initialSlot?.width ?? 84) - thumbInset * 2);

  const [shown, setShown] = React.useState(selectedIndex >= 0);
  const [dragging, setDragging] = React.useState(false);
  const pillLayerRef = React.useRef<HostMotionLayerHandle | null>(null);
  const lensController = useLensController();

  const stateRef = React.useRef({
    x: initialX,
    width: initialWidth,
    lift: 0,
    shown: selectedIndex >= 0,
  });
  const springsRef = React.useRef<{ x: Spring; width: Spring; lift: Spring } | null>(null);
  const reducedRef = React.useRef(reducedMotion);
  reducedRef.current = reducedMotion;

  const metricsRef = React.useRef({
    baseLeft,
    baseTop,
    lensOffsetLeft,
    lensOffsetTop,
    growX,
    growY,
    pillHeight,
  });
  metricsRef.current = {
    baseLeft,
    baseTop,
    lensOffsetLeft,
    lensOffsetTop,
    growX,
    growY,
    pillHeight,
  };

  const latestRef = React.useRef({ slots, selectedIndex, isDisabledAt, onCommit });
  latestRef.current = { slots, selectedIndex, isDisabledAt, onCommit };

  const gestureRef = React.useRef<{
    id: number;
    startX: number;
    startY: number;
    anchorCenter: number;
    anchorIndex: number;
    moved: boolean;
  } | null>(null);
  const suppressUntilRef = React.useRef(0);
  const prevMeasuredRef = React.useRef(false);

  const computeLayerSnapshot = React.useCallback(() => {
    const cur = stateRef.current;
    const {
      baseLeft: bl,
      baseTop: bt,
      lensOffsetLeft: lol,
      lensOffsetTop: lot,
      growX: gx,
      growY: gy,
      pillHeight: ph,
    } = metricsRef.current;
    const liftClamped = clamp(cur.lift, 0, 1);
    const growDx = gx * cur.lift;
    const growDy = gy * cur.lift;
    const left = Number((bl + cur.x - growDx * 0.5).toFixed(2));
    const top = Number((bt - growDy * 0.5).toFixed(2));
    const rawLensBl = typeof lol === 'function' ? lol() : (lol ?? bl);
    const rawLensBt = lot ?? bt;
    const lensLeft = Number((rawLensBl + cur.x - growDx * 0.5).toFixed(2));
    const lensTop = Number((rawLensBt - growDy * 0.5).toFixed(2));
    const width = Number(Math.max(12, cur.width + growDx).toFixed(2));
    const height = Number(Math.max(12, ph + growDy).toFixed(2));
    const restOpacity = clamp(1 - liftClamped * 1.25, 0, 1);
    return { left, top, lensLeft, lensTop, width, height, liftClamped, restOpacity };
  }, []);

  const syncCompositor = React.useCallback(() => {
    const snap = computeLayerSnapshot();
    pillLayerRef.current?.set({
      left: snap.left,
      top: snap.top,
      width: snap.width,
      height: snap.height,
      opacity: snap.restOpacity,
    });
    if (lensController.isActive) {
      lensController.update({
        left: snap.lensLeft,
        top: snap.lensTop,
        width: snap.width,
        height: snap.height,
        opacity: snap.liftClamped,
      });
    }
    if (!gestureRef.current && lensController.isActive && stateRef.current.lift <= 0.008) {
      lensController.hide();
    }
  }, [computeLayerSnapshot, lensController]);

  React.useEffect(() => {
    const cur = stateRef.current;
    const xSpring = createSpring(
      cur.x,
      REST_SPRINGS[0],
      REST_SPRINGS[1],
      (v) => {
        stateRef.current.x = v;
        scheduleAfterSpringTick(syncCompositor);
      },
      () => reducedRef.current,
    );
    const widthSpring = createSpring(
      cur.width,
      REST_SPRINGS[0],
      REST_SPRINGS[1],
      (v) => {
        stateRef.current.width = v;
        scheduleAfterSpringTick(syncCompositor);
      },
      () => reducedRef.current,
    );
    const liftSpring = createSpring(
      0,
      REST_SPRINGS[2],
      REST_SPRINGS[3],
      (v) => {
        stateRef.current.lift = v;
        scheduleAfterSpringTick(syncCompositor);
      },
      () => reducedRef.current,
    );
    springsRef.current = { x: xSpring, width: widthSpring, lift: liftSpring };
    return () => {
      springsRef.current = null;
      xSpring.stop();
      widthSpring.stop();
      liftSpring.stop();
    };
  }, [syncCompositor]);

  const drive = React.useCallback(
    (targetLeft: number, targetSlotWidth: number, lifted: boolean, instant = false) => {
      const targetWidth = Math.max(12, targetSlotWidth - thumbInset * 2);
      if (!stateRef.current.shown) {
        stateRef.current.shown = true;
        setShown(true);
      }
      if (lifted) {
        const snap = computeLayerSnapshot();
        lensController.show({
          left: snap.lensLeft,
          top: snap.lensTop,
          width: snap.width,
          height: snap.height,
          opacity: snap.liftClamped,
        });
      }
      const springs = springsRef.current;
      if (!springs) {
        stateRef.current.x = targetLeft;
        stateRef.current.width = targetWidth;
        stateRef.current.lift = lifted ? 1 : 0;
        syncCompositor();
        return;
      }
      const [sx, dx, sl, dl] = gestureRef.current ? DRAG_SPRINGS : REST_SPRINGS;
      springs.x.tune(sx, dx);
      springs.width.tune(sx, dx);
      springs.lift.tune(sl, dl);
      springs.x.set(targetLeft, instant);
      springs.width.set(targetWidth, instant);
      springs.lift.set(lifted ? 1 : 0, instant);
      if (instant) syncCompositor();
    },
    [computeLayerSnapshot, lensController, syncCompositor, thumbInset],
  );

  const prevLayoutSyncRef = React.useRef({
    selectedIndex,
    left: initialX,
    width: initialSlot?.width ?? 84,
    shown: selectedIndex >= 0,
  });
  React.useLayoutEffect(() => {
    if (gestureRef.current) return;
    if (selectedIndex < 0 || !slots[selectedIndex]) {
      if (stateRef.current.shown) {
        stateRef.current.shown = false;
        setShown(false);
      }
      prevLayoutSyncRef.current = { selectedIndex, left: 0, width: 0, shown: false };
      springsRef.current?.lift.set(0, true);
      lensController.hide();
      return;
    }
    const slot = slots[selectedIndex]!;
    const prev = prevLayoutSyncRef.current;
    if (
      prev.shown &&
      prev.selectedIndex === selectedIndex &&
      Math.abs(prev.left - slot.left) < 0.05 &&
      Math.abs(prev.width - slot.width) < 0.05
    ) {
      if (measured) prevMeasuredRef.current = true;
      return;
    }
    const wasShown = stateRef.current.shown;
    const instant = !wasShown || (measured && !prevMeasuredRef.current);
    if (measured) prevMeasuredRef.current = true;
    prevLayoutSyncRef.current = {
      selectedIndex,
      left: slot.left,
      width: slot.width,
      shown: true,
    };
    drive(slot.left, slot.width, false, instant);
  }, [drive, lensController, measured, selectedIndex, slots]);

  const nearestIndexAt = React.useCallback((localX: number): number => {
    const list = latestRef.current.slots;
    if (list.length === 0) return -1;
    let best = 0;
    let bestDist = Infinity;
    for (let i = 0; i < list.length; i++) {
      const s = list[i]!;
      const dist = Math.abs(localX - (s.left + s.width / 2));
      if (dist < bestDist) {
        bestDist = dist;
        best = i;
      }
    }
    return best;
  }, []);

  const settleCurrent = React.useCallback(() => {
    const { selectedIndex: idx, slots: list } = latestRef.current;
    if (idx >= 0 && list[idx]) {
      drive(list[idx]!.left, list[idx]!.width, false, false);
    } else {
      stateRef.current.shown = false;
      setShown(false);
      springsRef.current?.lift.set(0);
    }
  }, [drive]);

  const onPointerDownEvent = React.useCallback(
    (event: HostSurfacePointerEvent) => {
      if (event.button !== 0 || gestureRef.current || latestRef.current.slots.length === 0) return;
      const localX = event.clientX - event.rect.left - padLeft;
      const idx = nearestIndexAt(localX);
      const slot = latestRef.current.slots[idx];
      if (idx < 0 || !slot || latestRef.current.isDisabledAt?.(idx)) return;
      const wasShown = stateRef.current.shown;
      gestureRef.current = {
        id: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        anchorCenter: slot.left + slot.width / 2,
        anchorIndex: idx,
        moved: false,
      };
      drive(slot.left, slot.width, true, !wasShown);
    },
    [drive, nearestIndexAt, padLeft],
  );

  const onPointerMoveEvent = React.useCallback(
    (event: HostSurfacePointerEvent) => {
      const g = gestureRef.current;
      if (!g || event.pointerId !== g.id) return;
      const dx = event.clientX - g.startX;
      const dy = event.clientY - g.startY;
      if (!g.moved && (Math.abs(dx) > 4 || Math.abs(dy) > 6)) {
        g.moved = true;
        setDragging(true);
        event.setPointerCapture();
      }
      if (!g.moved) return;
      const list = latestRef.current.slots;
      const first = list[0];
      const last = list[list.length - 1];
      if (!first || !last) return;
      const center = clamp(
        g.anchorCenter + dx,
        first.left + first.width / 2,
        last.left + last.width / 2,
      );
      const hoverIdx = nearestIndexAt(center);
      const hoverSlot = list[hoverIdx] ?? first;
      const maxLeft = Math.max(0, last.left + last.width - hoverSlot.width);
      drive(clamp(center - hoverSlot.width / 2, 0, maxLeft), hoverSlot.width, true, false);
    },
    [drive, nearestIndexAt],
  );

  const onPointerUpEvent = React.useCallback(
    (event: HostSurfacePointerEvent) => {
      const g = gestureRef.current;
      if (!g || event.pointerId !== g.id) return;
      if (event.hasPointerCapture()) event.releasePointerCapture();
      gestureRef.current = null;
      if (g.moved) setDragging(false);
      suppressUntilRef.current = nowMs() + 280;
      const targetIdx = g.moved
        ? nearestIndexAt(g.anchorCenter + (event.clientX - g.startX))
        : g.anchorIndex;
      const settledIdx = latestRef.current.onCommit(targetIdx, g.moved);
      const settledSlot = settledIdx !== false ? latestRef.current.slots[settledIdx] : undefined;
      if (settledSlot) {
        drive(settledSlot.left, settledSlot.width, false, false);
        return;
      }
      settleCurrent();
    },
    [drive, nearestIndexAt, settleCurrent],
  );

  const onPointerCancel = React.useCallback(() => {
    const g = gestureRef.current;
    if (!g) return;
    gestureRef.current = null;
    if (g.moved) setDragging(false);
    settleCurrent();
  }, [settleCurrent]);

  const handleKeyDown = React.useCallback((index: number, event: HostKeyEvent) => {
    if (!NAV_KEYS.has(event.key)) return;
    const { slots: list, isDisabledAt: disabledFn, onCommit: commitFn } = latestRef.current;
    if (list.length === 0) return;
    event.preventDefault();
    let next = -1;
    if (event.key === 'Home') {
      next = list.findIndex((_, i) => !disabledFn?.(i));
    } else if (event.key === 'End') {
      for (let i = list.length - 1; i >= 0; i--) {
        if (!disabledFn?.(i)) {
          next = i;
          break;
        }
      }
    } else {
      const step = event.key === 'ArrowRight' ? 1 : -1;
      for (let offset = 1; offset <= list.length; offset++) {
        const cand = (index + step * offset + list.length) % list.length;
        if (!disabledFn?.(cand)) {
          next = cand;
          break;
        }
      }
    }
    if (next >= 0) commitFn(next, true);
  }, []);

  const activateSlot = React.useCallback(
    (index: number) => {
      if (nowMs() < suppressUntilRef.current) return;
      const g = gestureRef.current;
      if (g?.moved) return;
      gestureRef.current = null;
      suppressUntilRef.current = nowMs() + 280;
      const settledIdx = latestRef.current.onCommit(index, false);
      const settledSlot = settledIdx !== false ? latestRef.current.slots[settledIdx] : undefined;
      if (settledSlot) {
        drive(settledSlot.left, settledSlot.width, false, false);
      } else {
        settleCurrent();
      }
    },
    [drive, settleCurrent],
  );

  const snap = computeLayerSnapshot();
  return {
    shown,
    dragging,
    initialPillLayer: {
      left: snap.left,
      top: snap.top,
      width: snap.width,
      height: snap.height,
      opacity: snap.restOpacity,
    },
    pillLayerRef,
    lensController,
    shouldIgnoreActivate: () => nowMs() < suppressUntilRef.current,
    activateSlot,
    syncLensPosition: syncCompositor,
    onPointerDownEvent,
    onPointerMoveEvent,
    onPointerUpEvent,
    onPointerCancel,
    handleKeyDown,
  };
}

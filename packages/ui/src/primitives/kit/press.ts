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
import { createSpring, type Spring } from './spring.js';

interface PressFeel {
  readonly grow: number;
  readonly press: readonly [number, number];
  readonly release: readonly [number, number];
}

const POINTER_FEEL: PressFeel = { grow: 6, press: [417.6, 29.2], release: [230, 23.7] };
const TOUCH_FEEL: PressFeel = { grow: 15, press: [515, 27.3], release: [250, 11.8] };
const KEY_HELD_MS = 120;
const REST_LAYER: ImperativeLayerValues = { x: 0, y: 0, scaleX: 1, scaleY: 1 };

export interface InteractivePressState {
  readonly motionLayer: ImperativeLayerValues;
  readonly motionLayerRef: React.RefObject<HostMotionLayerHandle | null>;
  readonly onLayout: (size: { readonly width: number; readonly height: number }) => void;
  readonly onPointerDownEvent: (event: HostSurfacePointerEvent) => void;
  readonly onPointerMoveEvent: (event: HostSurfacePointerEvent) => void;
  readonly onPointerUpEvent: (event: HostSurfacePointerEvent) => void;
  readonly onPointerCancel: () => void;
  readonly onKeyDown: (event: HostKeyEvent) => void;
  readonly onBlur: () => void;
  readonly onPressStart: () => void;
  readonly onPressEnd: () => void;
}

/**
 * Interactive tactile press & elastic drag-pull engine.
 * Drives `scaleX`, `scaleY`, `x`, and `y` directly on the compositor via `motionLayerRef`
 * with ZERO React `setState` calls on press, move, or release.
 */
export function useInteractivePress(options: {
  readonly active?: boolean;
  readonly disabled?: boolean;
  readonly stretches?: boolean;
  readonly reducedMotion?: boolean;
  readonly pressedScale?: number;
}): InteractivePressState {
  const {
    active = true,
    disabled = false,
    stretches = true,
    reducedMotion = false,
    pressedScale,
  } = options;

  const motionLayerRef = React.useRef<HostMotionLayerHandle | null>(null);
  const sizeRef = React.useRef({ width: 96, height: 40 });
  const valuesRef = React.useRef<[number, number, number, number]>([1, 1, 0, 0]);
  const pressedRef = React.useRef(false);
  const springsRef = React.useRef<Spring[] | null>(null);
  const pointerRef = React.useRef<{
    id: number;
    x: number;
    y: number;
    width: number;
    height: number;
    feel: PressFeel;
  } | null>(null);
  const keyTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const reducedRef = React.useRef(reducedMotion);
  reducedRef.current = reducedMotion;

  const syncLayer = React.useCallback(() => {
    const [sx, sy, tx, ty] = valuesRef.current;
    motionLayerRef.current?.set({
      scaleX: sx,
      scaleY: sy,
      x: tx,
      y: ty,
    });
    if (
      !pressedRef.current &&
      Math.abs(sx - 1) < 1e-3 &&
      Math.abs(sy - 1) < 1e-3 &&
      Math.abs(tx) < 0.05 &&
      Math.abs(ty) < 0.05
    ) {
      motionLayerRef.current?.settle?.();
    }
  }, []);

  React.useEffect(() => {
    if (!active) return;
    const springs = ([1, 1, 0, 0] as const).map((initial, index) =>
      createSpring(
        initial,
        POINTER_FEEL.release[0],
        POINTER_FEEL.release[1],
        (next) => {
          valuesRef.current[index] = next;
          syncLayer();
        },
        () => reducedRef.current,
      ),
    );
    springsRef.current = springs;
    return () => {
      springsRef.current = null;
      for (const s of springs) s.stop();
      if (keyTimerRef.current !== null) {
        clearTimeout(keyTimerRef.current);
        keyTimerRef.current = null;
      }
    };
  }, [active, syncLayer]);

  const setTargets = React.useCallback(
    (
      next: readonly [number, number, number, number],
      [stiffness, damping]: readonly [number, number],
    ) => {
      const springs = springsRef.current;
      if (!springs) return;
      springs.forEach((spring, i) => {
        spring.tune(stiffness, damping);
        spring.set(next[i] ?? 0);
      });
    },
    [],
  );

  const trackPointer = React.useCallback(
    (event: HostSurfacePointerEvent) => {
      const p = pointerRef.current;
      if (!p) return;
      const width = Math.max(1, p.width);
      const height = Math.max(1, p.height);
      const base = pressedScale ?? 1 + p.feel.grow / Math.max(width, height);
      const aspect = width / height;
      const dx = (event.clientX - p.x) / Math.max(0.01, aspect);
      const dy = event.clientY - p.y;
      const length = Math.hypot(dx, dy);
      if (!length || !stretches) {
        setTargets([base, base, 0, 0], p.feel.press);
        return;
      }
      const nx = dx / length;
      const ny = dy / length;
      const rubber = 1 - 1 / (1 + length / height / Math.max(0.1, 5 * aspect));
      const stretch = 1 + (6 / height) * rubber * Math.abs(Math.abs(nx) - Math.abs(ny));
      const horizontal = Math.abs(nx) > Math.abs(ny);
      setTargets(
        [
          base * (horizontal ? stretch : 1 / stretch),
          base * (horizontal ? 1 / stretch : stretch),
          nx * 8 * rubber,
          ny * 8 * rubber,
        ],
        p.feel.press,
      );
    },
    [setTargets, stretches, pressedScale],
  );

  const endPointer = React.useCallback(
    (event?: HostSurfacePointerEvent) => {
      const p = pointerRef.current;
      if (!p || (event && event.pointerId !== p.id)) return;
      if (event?.hasPointerCapture()) event.releasePointerCapture();
      pointerRef.current = null;
      pressedRef.current = false;
      setTargets([1, 1, 0, 0], p.feel.release);
    },
    [setTargets],
  );

  const onPointerDownEvent = React.useCallback(
    (event: HostSurfacePointerEvent) => {
      if (!active || disabled || event.button !== 0 || pointerRef.current) return;
      const width = event.rect.width > 0 ? event.rect.width : sizeRef.current.width;
      const height = event.rect.height > 0 ? event.rect.height : sizeRef.current.height;
      pointerRef.current = {
        id: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        width,
        height,
        feel: event.pointerType === 'mouse' ? POINTER_FEEL : TOUCH_FEEL,
      };
      pressedRef.current = true;
      event.setPointerCapture();
      trackPointer(event);
    },
    [active, disabled, trackPointer],
  );

  const onPointerMoveEvent = React.useCallback(
    (event: HostSurfacePointerEvent) => {
      if (pointerRef.current && event.pointerId === pointerRef.current.id) {
        trackPointer(event);
      }
    },
    [trackPointer],
  );

  const onPointerUpEvent = React.useCallback(
    (event: HostSurfacePointerEvent) => {
      endPointer(event);
    },
    [endPointer],
  );

  const onPointerCancel = React.useCallback(() => {
    endPointer();
  }, [endPointer]);

  const onKeyDown = React.useCallback(
    (event: HostKeyEvent) => {
      if (!active || disabled || pointerRef.current) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key !== 'enter' && key !== ' ' && key !== 'space') return;
      if (keyTimerRef.current !== null) clearTimeout(keyTimerRef.current);
      pressedRef.current = true;
      const { width, height } = sizeRef.current;
      const grown = pressedScale ?? 1 + POINTER_FEEL.grow / Math.max(width, height, 1);
      setTargets([grown, grown, 0, 0], POINTER_FEEL.press);
      const started = nowMs();
      keyTimerRef.current = setTimeout(
        () => {
          keyTimerRef.current = null;
          if (pointerRef.current) return;
          pressedRef.current = false;
          setTargets([1, 1, 0, 0], POINTER_FEEL.release);
        },
        Math.max(16, KEY_HELD_MS - (nowMs() - started)),
      );
    },
    [active, disabled, setTargets, pressedScale],
  );

  const onBlur = React.useCallback(() => {
    if (keyTimerRef.current !== null) {
      clearTimeout(keyTimerRef.current);
      keyTimerRef.current = null;
    }
    if (pressedRef.current && !pointerRef.current) {
      pressedRef.current = false;
      setTargets([1, 1, 0, 0], POINTER_FEEL.release);
    }
  }, [setTargets]);

  const onPressStart = React.useCallback(() => {
    if (!active || disabled) return;
    pressedRef.current = true;
    const scale =
      pressedScale ??
      1 + POINTER_FEEL.grow / Math.max(sizeRef.current.width, sizeRef.current.height, 1);
    setTargets([scale, scale, 0, 0], POINTER_FEEL.press);
  }, [active, disabled, pressedScale, setTargets]);
  const onPressEnd = React.useCallback(() => {
    pressedRef.current = false;
    setTargets([1, 1, 0, 0], POINTER_FEEL.release);
  }, [setTargets]);

  const onLayout = React.useCallback(
    (size: { readonly width: number; readonly height: number }) => {
      if (size.width > 0 && size.height > 0) {
        sizeRef.current = size;
      }
    },
    [],
  );

  return {
    motionLayer: REST_LAYER,
    motionLayerRef,
    onLayout,
    onPointerDownEvent,
    onPointerMoveEvent,
    onPointerUpEvent,
    onPointerCancel,
    onKeyDown,
    onBlur,
    onPressStart,
    onPressEnd,
  };
}

/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import * as React from 'react';
import { pct } from '../ir/geometry.js';
import { CanvasSurface } from '../primitives/media.js';
import { useHausUi } from '../primitives/context.js';
import type { HostSurfacePointerEvent } from '../renderers/host-media.js';
import { assignRef } from '../renderers/scroll-handle.js';
import { composeStyles } from '../styles/sheet.js';
import type {
  CanvasContextAttributes,
  CanvasContextKind,
  CanvasHandle,
  CanvasPointerInfo,
  CanvasProps,
  CanvasSize,
  UniversalCanvasElement,
} from './types.js';

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** Triggers platform presentation (`gl.endFrameEXP` on RN, GPU upload on GPUI, no-op on DOM). */
export function presentCanvas(canvas: UniversalCanvasElement | null | undefined): void {
  if (!canvas) return;
  if (typeof canvas.present === 'function') {
    canvas.present();
  } else if (typeof canvas.flush === 'function') {
    canvas.flush();
  }
}

export function resolveCanvasDpr(
  dprProp: number | readonly [number, number] | undefined,
  viewportDpr: number,
): number {
  const base = Number.isFinite(viewportDpr) && viewportDpr > 0 ? viewportDpr : 1;
  if (typeof dprProp === 'number' && Number.isFinite(dprProp) && dprProp > 0) {
    return dprProp;
  }
  const [minDpr, maxDpr] = Array.isArray(dprProp) ? dprProp : [1, 2];
  return clamp(base, minDpr, maxDpr);
}

export function computeCanvasSize(
  logicalWidth: number,
  logicalHeight: number,
  dpr: number,
  maxBackingPixels?: number,
): CanvasSize {
  const w = Math.max(1, Math.round(logicalWidth));
  const h = Math.max(1, Math.round(logicalHeight));
  let effectiveDpr = dpr;
  if (maxBackingPixels && maxBackingPixels > 0) {
    const area = w * effectiveDpr * (h * effectiveDpr);
    if (area > maxBackingPixels) {
      effectiveDpr *= Math.sqrt(maxBackingPixels / area);
    }
  }
  return {
    width: w,
    height: h,
    pixelWidth: Math.max(1, Math.round(w * effectiveDpr)),
    pixelHeight: Math.max(1, Math.round(h * effectiveDpr)),
    dpr: effectiveDpr,
  };
}

function toPointerInfo(event: HostSurfacePointerEvent): CanvasPointerInfo {
  const width = Math.max(1, event.rect.width);
  const height = Math.max(1, event.rect.height);
  const x = event.clientX - event.rect.left;
  const y = event.clientY - event.rect.top;
  const u = clamp(x / width, 0, 1);
  const v = clamp(y / height, 0, 1);
  return {
    x,
    y,
    u,
    v,
    ndcX: u * 2 - 1,
    ndcY: -(v * 2 - 1),
    pointerId: event.pointerId,
    pointerType: event.pointerType,
    button: event.button,
    buttons: event.buttons,
    rect: event.rect,
    raw: event,
    preventDefault: () => event.preventDefault?.(),
    stopPropagation: () => event.stopPropagation?.(),
  };
}

function acquireContext(
  canvas: UniversalCanvasElement,
  kind: CanvasContextKind,
  attrs?: CanvasContextAttributes,
): unknown {
  const opts = attrs ? ({ ...attrs } as Record<string, unknown>) : undefined;
  if (kind === '2d') {
    return canvas.getContext('2d', opts);
  }
  if (kind === 'webgl2') {
    return (
      canvas.getContext('webgl2', opts) ??
      canvas.getContext('webgl', opts) ??
      canvas.getContext('experimental-webgl', opts)
    );
  }
  return (
    canvas.getContext('webgl', opts) ??
    canvas.getContext('webgl2', opts) ??
    canvas.getContext('experimental-webgl', opts)
  );
}

function scheduleRaf(cb: (nowMs: number) => void): () => void {
  const raf = globalThis.requestAnimationFrame;
  const caf = globalThis.cancelAnimationFrame;
  if (typeof raf === 'function') {
    const id = raf(cb);
    return () => {
      if (typeof caf === 'function') caf(id);
    };
  }
  const timer = setTimeout(() => cb(performance.now()), 16);
  return () => clearTimeout(timer);
}

/**
 * Universal cross-platform `<Canvas>` component in `@haus/ui`.
 * Runs identically across Web/Electron DOM, Haus's GPUI + GPUIX fork (Skia 2D & OpenGL Core WebGL2),
 * and React Native (`expo-gl` WebGL2 & `react-native-svg` Canvas 2D), with automatic DPR scaling,
 * demand/always frame loops, normalized pointer/wheel events, and framebuffer presentation.
 */
export function Canvas({
  id,
  className,
  style,
  surfaceTokens,
  dataAttrs,
  role,
  tabIndex,
  ariaHidden,
  ariaLabel,
  ariaValueText,
  context = '2d',
  contextAttributes,
  width,
  height,
  dpr,
  maxBackingPixels = 1_600_000,
  frameloop = 'demand',
  maxFps,
  paused = false,
  canvasRef,
  handleRef,
  onReady,
  onResize,
  onFrame,
  onContextError,
  onPointerEnter,
  onPointerLeave,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
  onWheel,
  preventWheelScroll,
  onClickRatio,
  onKeyDown,
  fallback,
}: CanvasProps): React.ReactElement {
  const ui = useHausUi();
  const resolvedDpr = resolveCanvasDpr(dpr, ui.viewport.dpr);
  const [layoutSize, setLayoutSize] = React.useState<{
    readonly width: number;
    readonly height: number;
  }>(() => ({
    width: Math.max(1, Math.round(width ?? 300)),
    height: Math.max(1, Math.round(height ?? 180)),
  }));
  const [contextFailed, setContextFailed] = React.useState(false);
  const [readyVersion, setReadyVersion] = React.useState(0);

  const size = React.useMemo(
    () =>
      computeCanvasSize(
        width ?? layoutSize.width,
        height ?? layoutSize.height,
        resolvedDpr,
        maxBackingPixels,
      ),
    [width, height, layoutSize.width, layoutSize.height, resolvedDpr, maxBackingPixels],
  );

  const canvasNodeRef = React.useRef<UniversalCanvasElement | null>(null);
  const glOr2dRef = React.useRef<unknown>(null);
  const sizeRef = React.useRef<CanvasSize>(size);
  sizeRef.current = size;

  const callbacksRef = React.useRef({
    onReady,
    onResize,
    onFrame,
    onContextError,
    frameloop,
    maxFps,
    paused,
  });
  callbacksRef.current = {
    onReady,
    onResize,
    onFrame,
    onContextError,
    frameloop,
    maxFps,
    paused,
  };

  const cleanupReadyRef = React.useRef<(() => void) | null>(null);
  const frameIndexRef = React.useRef(0);
  const startTimeRef = React.useRef<number | null>(null);
  const lastFrameTimeRef = React.useRef<number | null>(null);
  const cancelLoopRef = React.useRef<(() => void) | null>(null);
  const demandQueuedRef = React.useRef(false);

  const present = React.useCallback(() => {
    presentCanvas(canvasNodeRef.current);
  }, []);

  const runSingleFrame = React.useCallback(
    (nowMs: number) => {
      const node = canvasNodeRef.current;
      const ctxObj = glOr2dRef.current;
      if (!node || !ctxObj) return;
      if (startTimeRef.current === null) startTimeRef.current = nowMs;
      const prev = lastFrameTimeRef.current ?? nowMs;
      lastFrameTimeRef.current = nowMs;
      const deltaSec = Math.min(0.1, Math.max(0, (nowMs - prev) / 1000));
      const timeSec = (nowMs - startTimeRef.current) / 1000;
      const frameIndex = frameIndexRef.current++;

      callbacksRef.current.onFrame?.({
        canvas: node,
        context: ctxObj,
        size: sizeRef.current,
        timeSec,
        deltaSec,
        frameIndex,
        present,
        invalidate: invalidateRef.current,
      });
      present();
    },
    [present],
  );

  const invalidateRef = React.useRef<() => void>(() => undefined);
  const invalidate = React.useCallback(() => {
    if (callbacksRef.current.paused || callbacksRef.current.frameloop === 'never') return;
    if (!canvasNodeRef.current || !glOr2dRef.current) return;
    if (callbacksRef.current.frameloop === 'always') return;
    if (demandQueuedRef.current) return;
    demandQueuedRef.current = true;
    cancelLoopRef.current?.();
    cancelLoopRef.current = scheduleRaf((nowMs) => {
      demandQueuedRef.current = false;
      cancelLoopRef.current = null;
      runSingleFrame(nowMs);
    });
  }, [runSingleFrame]);
  invalidateRef.current = invalidate;

  // Keep imperative CanvasHandle up-to-date for parent refs.
  React.useLayoutEffect(() => {
    if (!handleRef) return;
    const handle: CanvasHandle = {
      get canvas() {
        return canvasNodeRef.current;
      },
      get context() {
        return glOr2dRef.current;
      },
      get size() {
        return sizeRef.current;
      },
      present,
      invalidate,
    };
    assignRef(handleRef, handle);
    return () => assignRef(handleRef, null);
  }, [handleRef, invalidate, present]);

  // Synchronize backing resolution when container layout or DPR changes.
  React.useEffect(() => {
    const node = canvasNodeRef.current;
    if (!node) return;
    if (node.width !== size.pixelWidth) node.width = size.pixelWidth;
    if (node.height !== size.pixelHeight) node.height = size.pixelHeight;
    if (glOr2dRef.current) {
      callbacksRef.current.onResize?.(size);
      invalidate();
    }
  }, [invalidate, size]);

  // Manage continuous vs demand frame loop lifecycle.
  React.useEffect(() => {
    if (paused || frameloop === 'never') {
      cancelLoopRef.current?.();
      cancelLoopRef.current = null;
      demandQueuedRef.current = false;
      return;
    }
    if (!canvasNodeRef.current || !glOr2dRef.current) return;

    if (frameloop === 'demand') {
      invalidate();
      return () => {
        cancelLoopRef.current?.();
        cancelLoopRef.current = null;
        demandQueuedRef.current = false;
      };
    }

    let cancelled = false;
    const minIntervalMs = maxFps && maxFps > 0 ? 1000 / maxFps : 0;
    let lastRenderMs = 0;

    const tick = (nowMs: number) => {
      if (cancelled) return;
      if (minIntervalMs <= 0 || lastRenderMs === 0 || nowMs - lastRenderMs >= minIntervalMs - 1) {
        lastRenderMs = nowMs;
        runSingleFrame(nowMs);
      }
      if (!cancelled) {
        cancelLoopRef.current = scheduleRaf(tick);
      }
    };

    cancelLoopRef.current = scheduleRaf(tick);
    return () => {
      cancelled = true;
      cancelLoopRef.current?.();
      cancelLoopRef.current = null;
    };
  }, [frameloop, invalidate, maxFps, paused, readyVersion, runSingleFrame]);

  const handleCanvasReady = React.useCallback(
    (rawNode: unknown | null) => {
      cleanupReadyRef.current?.();
      cleanupReadyRef.current = null;
      cancelLoopRef.current?.();
      cancelLoopRef.current = null;
      demandQueuedRef.current = false;

      if (!rawNode || typeof rawNode !== 'object') {
        canvasNodeRef.current = null;
        glOr2dRef.current = null;
        assignRef(canvasRef, null);
        return;
      }

      const node = rawNode as UniversalCanvasElement;
      canvasNodeRef.current = node;
      assignRef(canvasRef, node);
      if (node.width !== sizeRef.current.pixelWidth) node.width = sizeRef.current.pixelWidth;
      if (node.height !== sizeRef.current.pixelHeight) node.height = sizeRef.current.pixelHeight;

      try {
        const ctxObj = acquireContext(node, context, contextAttributes);
        if (!ctxObj) {
          throw new Error(`Unable to acquire "${context}" canvas context.`);
        }
        glOr2dRef.current = ctxObj;
        setContextFailed(false);
        const cleanup = callbacksRef.current.onReady?.({
          canvas: node,
          context: ctxObj,
          size: sizeRef.current,
          present,
          invalidate: invalidateRef.current,
        });
        if (typeof cleanup === 'function') {
          cleanupReadyRef.current = cleanup;
        }
        setReadyVersion((v) => v + 1);
      } catch (err) {
        glOr2dRef.current = null;
        setContextFailed(true);
        callbacksRef.current.onContextError?.(err instanceof Error ? err : new Error(String(err)));
      }
    },
    [canvasRef, context, contextAttributes, present],
  );

  React.useEffect(() => {
    return () => {
      cancelLoopRef.current?.();
      cancelLoopRef.current = null;
      cleanupReadyRef.current?.();
      cleanupReadyRef.current = null;
    };
  }, []);

  const handleLayout = React.useCallback((measured: { width: number; height: number }) => {
    const nextW = Math.max(1, Math.round(measured.width));
    const nextH = Math.max(1, Math.round(measured.height));
    setLayoutSize((prev) =>
      prev.width === nextW && prev.height === nextH ? prev : { width: nextW, height: nextH },
    );
  }, []);

  if (contextFailed && fallback !== undefined) {
    return <>{fallback}</>;
  }

  const mergedStyle = composeStyles({ layout: { width: pct(100), height: pct(100) } }, style);

  return (
    <CanvasSurface
      id={id}
      contextKind={context}
      width={size.pixelWidth}
      height={size.pixelHeight}
      className={className}
      style={mergedStyle}
      surfaceTokens={surfaceTokens}
      dataAttrs={dataAttrs}
      role={role}
      tabIndex={tabIndex}
      ariaHidden={ariaHidden}
      ariaLabel={ariaLabel}
      ariaValueText={ariaValueText}
      onCanvasReady={handleCanvasReady}
      onLayout={handleLayout}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
      onPointerDownEvent={onPointerDown ? (ev) => onPointerDown(toPointerInfo(ev)) : undefined}
      onPointerMoveEvent={onPointerMove ? (ev) => onPointerMove(toPointerInfo(ev)) : undefined}
      onPointerUpEvent={onPointerUp ? (ev) => onPointerUp(toPointerInfo(ev)) : undefined}
      onPointerCancel={onPointerCancel}
      onWheelEvent={onWheel}
      preventWheelScroll={preventWheelScroll}
      onClickRatio={onClickRatio}
      onKeyDown={onKeyDown}
    />
  );
}

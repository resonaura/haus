/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import * as React from 'react';
import { pct, px } from '../ir/geometry.js';
import { EdgeMask } from '../ir/masks.js';
import { useHausUi } from '../primitives/context.js';
import { Box } from '../primitives/elements.js';
import { CanvasSurface, VectorGraphic } from '../primitives/media.js';
import { buildCurveCommands, pathCommandsToSvgD } from './core/curves.js';
import { mixChartColors, resolveChartColor, resolveThresholdColor } from './core/palette.js';
import type { ChartColorInput, ChartThresholdStop } from './core/types.js';
import type { CanvasElementLike } from './render/canvas.js';
import {
  buildLiveStreamSegments,
  paintLiveSparkline,
  type LiveStreamSample,
} from './render/live-paint.js';
import { easeOutApple } from './render/motion.js';

export { buildLiveStreamSegments, type LiveStreamSample };

export interface LiveSparklineProps {
  readonly id?: string;
  readonly samples: readonly LiveStreamSample[];
  /** Rolling visible time span in milliseconds (default: `60_000`). */
  readonly windowMs?: number;
  /** Nominal incoming sample interval in ms used to size the jitter buffer (default: `1000`). */
  readonly intervalMs?: number;
  /** Minimum Y value (default: `0`). */
  readonly min?: number;
  /** Maximum Y value (default: `1`). */
  readonly max?: number;
  /** Theme semantic token (e.g. `'chart1'`, `'chart2'`, `'chart3'`), `ColorValue`, or CSS color. */
  readonly color?: ChartColorInput;
  /** Optional smooth threshold stops (e.g. warning/critical pressure colors). */
  readonly thresholds?: readonly ChartThresholdStop[];
  /** Curve smoothing tension in `[0, 1]` (default: `0.55`). */
  readonly smoothing?: number;
  /** Render translucent area gradient beneath the curve (default: `true`). */
  readonly fillArea?: boolean;
  /** Render a glowing live beacon dot at the leading edge (default: `true`). */
  readonly showBeacon?: boolean;
  /** Height in logical pixels (default: `36`). */
  readonly height?: number;
  /** Native `@haus/ui` gradient edge mask matching `Select` / `ScrollView` (`false` disables). */
  readonly edgeFadePx?: number | { readonly left?: number; readonly right?: number } | false;
  readonly className?: string;
}

const DEFAULT_WIDTH = 220;
const DEFAULT_EDGE_FADE_PX = 24;

function resolveSparklineMask(
  edgeFadePx: LiveSparklineProps['edgeFadePx'],
  showBeacon: boolean,
): EdgeMask | undefined {
  if (edgeFadePx === false) return undefined;
  if (typeof edgeFadePx === 'number') {
    const pxVal = Math.max(0, edgeFadePx);
    return pxVal > 0
      ? new EdgeMask({ left: pxVal, ...(showBeacon ? {} : { right: pxVal }) })
      : undefined;
  }
  const left = edgeFadePx?.left ?? DEFAULT_EDGE_FADE_PX;
  const right = edgeFadePx?.right ?? (showBeacon ? 0 : Math.round(DEFAULT_EDGE_FADE_PX * 0.6));
  if (left <= 0 && right <= 0) return undefined;
  return new EdgeMask({
    ...(left > 0 ? { left } : {}),
    ...(right > 0 ? { right } : {}),
  });
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function scheduleFrame(cb: (nowMs: number) => void): () => void {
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
 * 60fps continuous-scroll live telemetry sparkline backed by `@haus/ui`'s Canvas2D
 * (Skia on GPUIX, HTML5 canvas on Electron/Web, SVG fallback on React Native).
 * Uses an adaptive jitter-buffered playhead so live server curves glide smoothly
 * across irregular polling ticks without stopping, jumping, or remounting.
 */
export const LiveSparkline = React.memo(function LiveSparkline({
  id,
  samples,
  windowMs = 60_000,
  intervalMs = 1000,
  min = 0,
  max = 1,
  color = 'chart1',
  thresholds,
  smoothing = 0.55,
  fillArea = true,
  showBeacon = true,
  height = 36,
  edgeFadePx,
  className,
}: LiveSparklineProps): React.ReactElement | null {
  const ctx = useHausUi();
  const [measuredWidth, setMeasuredWidth] = React.useState(DEFAULT_WIDTH);
  const canvasRef = React.useRef<CanvasElementLike | null>(null);
  const edgeMask = React.useMemo(
    () => resolveSparklineMask(edgeFadePx, showBeacon),
    [edgeFadePx, showBeacon],
  );

  const effectiveWidth = Math.max(48, Math.round(measuredWidth));
  const effectiveHeight = Math.max(18, Math.round(height));
  const dpr = Math.max(1, Math.min(3, ctx.viewport.dpr || 2));
  const reducedMotion = ctx.viewport.reducedMotion;
  const useCanvas =
    ctx.host.target !== 'react-native' &&
    (ctx.contentHost.renderCanvas !== undefined || ctx.host.target === 'react-dom');

  const latestValidVal = React.useMemo(() => {
    for (let i = samples.length - 1; i >= 0; i--) {
      const v = samples[i]!.value;
      if (v !== null && Number.isFinite(v)) return v;
    }
    return null;
  }, [samples]);

  const targetColor = React.useMemo(() => {
    const base = resolveChartColor(
      color,
      ctx.theme,
      resolveChartColor('chart1', ctx.theme, '#3b82f6'),
    );
    if (latestValidVal === null || !thresholds || thresholds.length === 0) return base;
    return resolveThresholdColor(latestValidVal, thresholds, ctx.theme, base);
  }, [color, ctx.theme, latestValidVal, thresholds]);

  const stateRef = React.useRef({
    samples,
    windowMs,
    intervalMs,
    min,
    max,
    targetColor,
    currentColor: targetColor,
    isDark: ctx.theme.mode === 'dark',
    smoothing,
    fillArea,
    showBeacon,
    width: effectiveWidth,
    height: effectiveHeight,
    dpr,
    reducedMotion,
  });
  stateRef.current = {
    ...stateRef.current,
    samples,
    windowMs,
    intervalMs,
    min,
    max,
    targetColor,
    isDark: ctx.theme.mode === 'dark',
    smoothing,
    fillArea,
    showBeacon,
    width: effectiveWidth,
    height: effectiveHeight,
    dpr,
    reducedMotion,
  };

  const playheadRef = React.useRef<{
    time: number | null;
    lastFrameMs: number | null;
    mountedAtMs: number;
    lastPaintedSig: string;
  }>({ time: null, lastFrameMs: null, mountedAtMs: performance.now(), lastPaintedSig: '' });

  const paintCurrentFrame = React.useCallback((nowMs: number, force = false) => {
    const node = canvasRef.current;
    const s = stateRef.current;
    const latestTime = s.samples.at(-1)?.time;
    if (!node || typeof node.getContext !== 'function' || latestTime === undefined) return;
    if (s.samples.length < 2) return;

    const ph = playheadRef.current;
    const dt = ph.lastFrameMs === null ? 8.33 : clamp(nowMs - ph.lastFrameMs, 0, 50);
    ph.lastFrameMs = nowMs;

    const firstTime = s.samples[0]?.time ?? latestTime;
    const availableSpan = Math.max(0, latestTime - firstTime);
    const targetBuffer = Math.max(s.intervalMs * 1.35, 1300);
    const bufferMs = Math.min(targetBuffer, availableSpan * 0.45);
    const idealPlayhead = latestTime - bufferMs;

    if (s.reducedMotion) {
      ph.time = latestTime;
      s.currentColor = s.targetColor;
    } else if (ph.time === null || Math.abs(idealPlayhead - ph.time) > s.windowMs * 0.35) {
      ph.time = Math.min(latestTime, idealPlayhead);
      s.currentColor = s.targetColor;
    } else {
      const drift = idealPlayhead - ph.time;
      const headroom = Math.max(0, latestTime - ph.time);
      const endBrake = headroom < 420 ? clamp(headroom / 420, 0, 1) : 1;
      const rate = clamp(1 + drift / 2000, 0.55, 1.55) * endBrake;
      ph.time = Math.min(latestTime, ph.time + dt * rate);
      if (s.currentColor !== s.targetColor) {
        s.currentColor = mixChartColors(s.currentColor, s.targetColor, clamp(dt / 220, 0.04, 1));
      }
    }

    const entranceOpacity = s.reducedMotion
      ? 1
      : easeOutApple(clamp((nowMs - ph.mountedAtMs) / 360, 0, 1));

    const sig = `${Math.round(ph.time)}|${s.width}x${s.height}@${s.dpr}|${s.currentColor}|${entranceOpacity.toFixed(3)}|${s.isDark ? 1 : 0}`;
    if (!force && sig === ph.lastPaintedSig) return;
    ph.lastPaintedSig = sig;

    paintLiveSparkline(node, {
      width: s.width,
      height: s.height,
      dpr: s.dpr,
      samples: s.samples,
      playheadTime: ph.time,
      windowMs: s.windowMs,
      min: s.min,
      max: s.max,
      strokeColor: s.currentColor,
      isDark: s.isDark,
      smoothing: s.smoothing,
      fillArea: s.fillArea,
      showBeacon: s.showBeacon,
      opacity: entranceOpacity,
    });
  }, []);

  React.useEffect(() => {
    if (!useCanvas) return;
    let cancelled = false;
    let cancelFrame: (() => void) | null = null;

    const renderFrame = (nowMs: number) => {
      if (cancelled) return;
      paintCurrentFrame(nowMs, false);
      if (!stateRef.current.reducedMotion) {
        cancelFrame = scheduleFrame(renderFrame);
      }
    };

    renderFrame(performance.now());
    return () => {
      cancelled = true;
      cancelFrame?.();
    };
  }, [useCanvas, reducedMotion, paintCurrentFrame]);

  // Repaint synchronously on layout/resize/theme updates so resizing canvas NEVER flashes blank.
  React.useLayoutEffect(() => {
    if (!useCanvas) return;
    paintCurrentFrame(performance.now(), true);
  }, [
    useCanvas,
    effectiveWidth,
    effectiveHeight,
    dpr,
    targetColor,
    ctx.theme.mode,
    reducedMotion,
    reducedMotion ? samples : null,
    samples.length < 2 ? samples.length : 2,
    paintCurrentFrame,
  ]);

  const handleLayout = React.useCallback((size: { readonly width: number }) => {
    const rounded = Math.round(size.width);
    if (rounded > 24) {
      setMeasuredWidth((prev) => (Math.abs(prev - rounded) >= 2 ? rounded : prev));
    }
  }, []);

  if (samples.length < 2) return null;

  if (!useCanvas) {
    const latestTime = samples.at(-1)?.time ?? Date.now();
    const { segments } = buildLiveStreamSegments(
      samples,
      latestTime,
      windowMs,
      effectiveWidth,
      effectiveHeight,
      min,
      max,
      showBeacon ? 9 : 2,
      25_000,
    );
    const paths = segments.map((seg) => ({
      d: pathCommandsToSvgD(buildCurveCommands(seg, 'smooth', smoothing)),
      fill: 'none',
      stroke: targetColor,
      strokeWidth: 1.8,
      strokeLinecap: 'round' as const,
      strokeLinejoin: 'round' as const,
    }));
    return (
      <Box
        id={id}
        className={className}
        ariaHidden
        onLayout={handleLayout}
        style={{
          layout: { width: pct(100), height: px(effectiveHeight), overflow: 'hidden' },
          ...(edgeMask ? { mask: edgeMask } : {}),
          pointerEvents: 'none',
        }}
      >
        <VectorGraphic
          viewWidth={effectiveWidth}
          viewHeight={effectiveHeight}
          width="100%"
          height={effectiveHeight}
          ariaHidden
          paths={paths}
        />
      </Box>
    );
  }

  return (
    <Box
      id={id}
      className={className}
      ariaHidden
      style={{
        layout: { width: pct(100), height: px(effectiveHeight), overflow: 'hidden' },
        ...(edgeMask ? { mask: edgeMask } : {}),
        pointerEvents: 'none',
      }}
    >
      <CanvasSurface
        id={id ? `${id}-canvas` : undefined}
        canvasRef={canvasRef}
        width={Math.round(effectiveWidth * dpr)}
        height={Math.round(effectiveHeight * dpr)}
        ariaHidden
        onLayout={handleLayout}
        style={{ layout: { width: pct(100), height: pct(100) }, pointerEvents: 'none' }}
      />
    </Box>
  );
});

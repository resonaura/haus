/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import * as React from 'react';
import { colorToken, corners, insets, pct, px, transparentColor } from '../../ir/geometry.js';
import { SolidMaterial } from '../../ir/materials.js';
import { useHausUi } from '../../primitives/context.js';
import { Box, Pressable, Row, Stack, Text } from '../../primitives/elements.js';
import { CanvasSurface, VectorGraphic } from '../../primitives/media.js';
import type { HostKeyEvent, HostSurfacePointerEvent } from '../../renderers/host.js';
import { parseColorInput } from '../../tokens/controls.js';
import { buildChartScene } from '../builders/index.js';
import { hitTestChartScene, type ChartLegendEntry } from '../core/scene.js';
import type { ChartTooltipPayload, HausChartSpec } from '../core/types.js';
import type { CanvasElementLike } from './canvas.js';
import { serializeChartSceneToSvg } from './svg.js';
import { ChartTooltipOverlay } from './tooltip.js';
import { useAnimatedChartCanvas } from './use-animated-canvas.js';

export interface ChartSurfaceProps {
  readonly id?: string;
  readonly spec: HausChartSpec;
  readonly width?: number;
  readonly height?: number;
  readonly className?: string;
  readonly onHoverChange?: (tooltip: ChartTooltipPayload | null, index: number | null) => void;
}

const DEFAULT_FALLBACK_WIDTH = 520;

export function ChartSurface({
  id,
  spec,
  width: explicitWidth,
  height = 220,
  className,
  onHoverChange,
}: ChartSurfaceProps): React.ReactElement {
  const ctx = useHausUi();
  const autoId = React.useId().replaceAll(/[^a-zA-Z0-9_-]/g, '');
  const baseId = id ?? `haus-chart-${autoId}`;

  const [measuredWidth, setMeasuredWidth] = React.useState<number>(
    explicitWidth ?? DEFAULT_FALLBACK_WIDTH,
  );
  const [activeIndex, setActiveIndex] = React.useState<number | null>(null);
  const [hiddenIds, setHiddenIds] = React.useState<ReadonlySet<string>>(() => new Set());
  const canvasRef = React.useRef<CanvasElementLike | null>(null);

  const effectiveWidth = Math.max(
    64,
    Math.round(explicitWidth ?? (measuredWidth > 16 ? measuredWidth : DEFAULT_FALLBACK_WIDTH)),
  );
  const effectiveHeight = Math.max(28, Math.round(height));
  const interactive = spec.interactive !== false && spec.kind !== 'sparkline';

  // Use native Canvas2D on GPUIX (Skia) and React DOM (HTML5 canvas), direct SVG on React Native / native-ir.
  const useCanvas =
    ctx.host.target !== 'react-native' &&
    (ctx.contentHost.renderCanvas !== undefined || ctx.host.target === 'react-dom');

  const scene = React.useMemo(
    () =>
      buildChartScene(spec, {
        width: effectiveWidth,
        height: effectiveHeight,
        theme: ctx.theme,
        hiddenIds,
        activeIndex,
      }),
    [spec, effectiveWidth, effectiveHeight, ctx.theme, hiddenIds, activeIndex],
  );

  const activeTooltip =
    interactive && activeIndex !== null ? (scene.hitTargets[activeIndex]?.tooltip ?? null) : null;

  const hoverCallbackRef = React.useRef(onHoverChange);
  hoverCallbackRef.current = onHoverChange;
  React.useEffect(() => {
    hoverCallbackRef.current?.(activeTooltip, activeIndex);
  }, [activeTooltip, activeIndex]);

  // Reset out-of-range active index when dataset shrinks
  React.useEffect(() => {
    if (activeIndex !== null && activeIndex >= scene.hitTargets.length) {
      setActiveIndex(null);
    }
  }, [activeIndex, scene.hitTargets.length]);

  const dpr = Math.max(1, Math.min(3, ctx.viewport.dpr || 2));
  useAnimatedChartCanvas({
    useCanvas,
    canvasRef,
    scene,
    spec,
    width: effectiveWidth,
    height: effectiveHeight,
    theme: ctx.theme,
    hiddenIds,
    dpr,
    reducedMotion: ctx.viewport.reducedMotion,
  });

  const svgMarkup = React.useMemo(
    () =>
      useCanvas
        ? undefined
        : serializeChartSceneToSvg(scene, {
            idPrefix: baseId,
            fontSans: ctx.theme.palette.fontFamilies.sans,
            fontMono: ctx.theme.palette.fontFamilies.mono,
          }),
    [
      useCanvas,
      scene,
      baseId,
      ctx.theme.palette.fontFamilies.sans,
      ctx.theme.palette.fontFamilies.mono,
    ],
  );

  const updatePointerHit = React.useCallback(
    (event: HostSurfacePointerEvent) => {
      if (!interactive || scene.hitTargets.length === 0) return;
      const rectW = event.rect.width > 0 ? event.rect.width : effectiveWidth;
      const rectH = event.rect.height > 0 ? event.rect.height : effectiveHeight;
      const localX = ((event.clientX - event.rect.left) / rectW) * scene.width;
      const localY = ((event.clientY - event.rect.top) / rectH) * scene.height;
      const hit = hitTestChartScene(scene, localX, localY);
      setActiveIndex((prev) => (prev === hit ? prev : hit));
    },
    [interactive, scene, effectiveWidth, effectiveHeight],
  );

  const handleLeave = React.useCallback(() => {
    setActiveIndex(null);
  }, []);

  const handleKeyDown = React.useCallback(
    (event: HostKeyEvent) => {
      if (!interactive || scene.hitTargets.length === 0) return;
      const total = scene.hitTargets.length;
      if (event.key === 'Escape') {
        event.preventDefault();
        setActiveIndex(null);
      } else if (event.key === 'Home') {
        event.preventDefault();
        setActiveIndex(0);
      } else if (event.key === 'End') {
        event.preventDefault();
        setActiveIndex(total - 1);
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        setActiveIndex((prev) => (prev === null ? total - 1 : Math.max(0, prev - 1)));
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        setActiveIndex((prev) => (prev === null ? 0 : Math.min(total - 1, prev + 1)));
      }
    },
    [interactive, scene.hitTargets.length],
  );

  const handleLayout = React.useCallback(
    (size: { readonly width: number; readonly height: number }) => {
      if (explicitWidth !== undefined) return;
      const rounded = Math.round(size.width);
      if (rounded > 16)
        setMeasuredWidth((prev) => (Math.abs(prev - rounded) >= 2 ? rounded : prev));
    },
    [explicitWidth],
  );

  const toggleSeries = React.useCallback((entry: ChartLegendEntry) => {
    setHiddenIds((prev) => {
      const next = new Set(prev);
      if (next.has(entry.id)) next.delete(entry.id);
      else next.add(entry.id);
      return next;
    });
  }, []);

  const showLegend =
    spec.showLegend !== undefined
      ? spec.showLegend && scene.legend.length > 0
      : scene.legend.length > 1 && spec.kind !== 'sparkline';

  const canToggleLegend =
    spec.kind === 'line' ||
    spec.kind === 'area' ||
    spec.kind === 'mixed' ||
    spec.kind === 'bar' ||
    spec.kind === 'pie' ||
    spec.kind === 'donut' ||
    spec.kind === 'scatter' ||
    spec.kind === 'bubble' ||
    spec.kind === 'radar' ||
    spec.kind === 'radial';

  return (
    <Stack
      id={baseId}
      className={className}
      gapPx={8}
      style={{ layout: { width: explicitWidth !== undefined ? px(explicitWidth) : pct(100) } }}
    >
      <Box
        id={`${baseId}-stage`}
        tabIndex={interactive ? 0 : undefined}
        role={interactive ? 'group' : 'img'}
        ariaLabel={scene.ariaSummary}
        onLayout={handleLayout}
        onKeyDown={interactive ? handleKeyDown : undefined}
        onPointerLeave={interactive ? handleLeave : undefined}
        style={{
          layout: {
            position: 'relative',
            width: pct(100),
            height: px(effectiveHeight),
            overflow: 'visible',
          },
        }}
      >
        {scene.empty ? (
          <Box
            style={{
              layout: {
                width: pct(100),
                height: pct(100),
                alignItems: 'center',
                justifyContent: 'center',
              },
            }}
          >
            <Text size={12.5} tone="muted">
              {spec.emptyMessage ?? 'No data available for this range'}
            </Text>
          </Box>
        ) : useCanvas ? (
          <CanvasSurface
            id={`${baseId}-canvas`}
            canvasRef={canvasRef}
            width={Math.round(effectiveWidth * dpr)}
            height={Math.round(effectiveHeight * dpr)}
            ariaLabel={scene.ariaSummary}
            onLayout={handleLayout}
            onPointerDownEvent={interactive ? updatePointerHit : undefined}
            onPointerMoveEvent={interactive ? updatePointerHit : undefined}
            onPointerLeave={interactive ? handleLeave : undefined}
            onPointerCancel={interactive ? handleLeave : undefined}
            style={{
              layout: { width: pct(100), height: pct(100) },
              cursor: interactive ? 'pointer' : 'default',
            }}
          />
        ) : (
          <Box
            onPointerDownEvent={interactive ? updatePointerHit : undefined}
            onPointerMoveEvent={interactive ? updatePointerHit : undefined}
            onPointerUpEvent={interactive ? handleLeave : undefined}
            onPointerCancel={interactive ? handleLeave : undefined}
            style={{ layout: { width: pct(100), height: pct(100) } }}
          >
            <VectorGraphic
              id={`${baseId}-svg`}
              preserveColors
              viewWidth={scene.width}
              viewHeight={scene.height}
              width="100%"
              height={effectiveHeight}
              ariaLabel={scene.ariaSummary}
              rawSvgMarkup={svgMarkup}
              style={{ layout: { width: pct(100), height: pct(100) } }}
            />
          </Box>
        )}

        {interactive && (
          <ChartTooltipOverlay
            tooltip={activeTooltip}
            containerWidth={effectiveWidth}
            containerHeight={effectiveHeight}
            idPrefix={baseId}
          />
        )}
      </Box>

      {showLegend && (
        <Row gapPx={8} wrap align="center">
          {scene.legend.map((entry) => {
            const swatch = parseColorInput(entry.color, ctx.theme.color('accent'));
            const content = (
              <Row align="center" gapPx={6}>
                <Box
                  ariaHidden
                  style={{
                    layout: { width: px(8), height: px(8), flexShrink: 0 },
                    corners: corners(999, 'round'),
                    material: new SolidMaterial(swatch),
                    opacity: entry.hidden ? 0.35 : 1,
                  }}
                />
                <Text
                  size={11}
                  tone={entry.hidden ? 'muted' : 'secondary'}
                  weight={500}
                  style={{ opacity: entry.hidden ? 0.5 : 1 }}
                >
                  {entry.label}
                </Text>
                {entry.valueText && (
                  <Text
                    size={11}
                    weight={600}
                    tone={entry.hidden ? 'muted' : 'primary'}
                    style={{
                      typography: { tabularNums: true },
                      opacity: entry.hidden ? 0.45 : 1,
                    }}
                  >
                    {entry.valueText}
                  </Text>
                )}
              </Row>
            );

            return canToggleLegend ? (
              <Pressable
                key={entry.id}
                id={`${baseId}-legend-${entry.id}`}
                ariaPressed={!entry.hidden}
                onActivate={() => toggleSeries(entry)}
                style={{
                  layout: { padding: insets(3, 8) },
                  material: new SolidMaterial(
                    entry.hidden ? transparentColor : colorToken('controlFill'),
                  ),
                  border: {
                    width: 0.75,
                    color: entry.hidden ? colorToken('borderSubtle') : transparentColor,
                  },
                  corners: corners(999, 'round'),
                  cursor: 'pointer',
                }}
              >
                {content}
              </Pressable>
            ) : (
              <Box
                key={entry.id}
                style={{
                  layout: { padding: insets(2, 6) },
                  corners: corners(999, 'round'),
                }}
              >
                {content}
              </Box>
            );
          })}
        </Row>
      )}
    </Stack>
  );
}

/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import * as React from 'react';
import { colorToken, corners, insets, px, rgba } from '../../ir/geometry.js';
import { SolidMaterial } from '../../ir/materials.js';
import { useHausUi } from '../../primitives/context.js';
import { Box, Row, Stack, Text } from '../../primitives/elements.js';
import { GlassRim } from '../../primitives/glass-rim.js';
import { createControlGlassMaterial, parseColorInput } from '../../tokens/controls.js';
import type { ChartTooltipPayload } from '../core/types.js';

export interface ChartTooltipOverlayProps {
  readonly tooltip: ChartTooltipPayload | null;
  readonly containerWidth: number;
  readonly containerHeight: number;
  readonly idPrefix?: string;
}

const TOOLTIP_RADIUS = 14;
const ESTIMATED_WIDTH = 188;
const EDGE_PADDING = 8;
const EXIT_DURATION_MS = 140;
const GLIDE_DURATION_MS = 135;
const APPLE_EASE: readonly [number, number, number, number] = [0.22, 1, 0.36, 1];

function computeTooltipPosition(
  tooltip: ChartTooltipPayload,
  containerWidth: number,
  containerHeight: number,
): { readonly left: number; readonly top: number } {
  const estimatedHeight =
    34 + (tooltip.subtitle ? 15 : 0) + tooltip.rows.length * 22 + (tooltip.footer ? 16 : 0);
  const spaceRight = containerWidth - tooltip.anchorX;
  const preferLeft = spaceRight < ESTIMATED_WIDTH + 20 && tooltip.anchorX > ESTIMATED_WIDTH + 20;
  const rawLeft = preferLeft ? tooltip.anchorX - ESTIMATED_WIDTH - 14 : tooltip.anchorX + 14;
  const left = Math.round(
    Math.max(EDGE_PADDING, Math.min(containerWidth - ESTIMATED_WIDTH - EDGE_PADDING, rawLeft)),
  );
  const rawTop = tooltip.anchorY - estimatedHeight * 0.45;
  const top = Math.round(
    Math.max(
      EDGE_PADDING,
      Math.min(Math.max(EDGE_PADDING, containerHeight - estimatedHeight - EDGE_PADDING), rawTop),
    ),
  );
  return { left, top };
}

/**
 * Apple-Way Liquid Glass floating hover overlay shared across GPUIX, Electron/Web, and Mobile.
 * Uses GPU-composited `motion` (`translate3d` / native Rust `motion.div`) for 120 FPS gliding
 * between hovered values, crisp entrance bloom, and soft fade-out dismissal.
 */
export function ChartTooltipOverlay({
  tooltip,
  containerWidth,
  containerHeight,
  idPrefix = 'haus-chart',
}: ChartTooltipOverlayProps): React.ReactElement | null {
  const ctx = useHausUi();
  const isDark = ctx.theme.mode === 'dark';
  const reducedMotion = ctx.viewport.reducedMotion;

  const [rendered, setRendered] = React.useState<ChartTooltipPayload | null>(tooltip);
  const exitTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  React.useEffect(() => {
    if (exitTimerRef.current) {
      clearTimeout(exitTimerRef.current);
      exitTimerRef.current = null;
    }
    if (tooltip) {
      setRendered(tooltip);
      return;
    }
    if (reducedMotion) {
      setRendered(null);
      return;
    }
    exitTimerRef.current = setTimeout(() => {
      exitTimerRef.current = null;
      setRendered(null);
    }, EXIT_DURATION_MS + 20);
    return () => {
      if (exitTimerRef.current) {
        clearTimeout(exitTimerRef.current);
        exitTimerRef.current = null;
      }
    };
  }, [tooltip, reducedMotion]);

  const glassMaterial = React.useMemo(
    () =>
      createControlGlassMaterial(
        ctx.theme,
        ctx.liquidGlass,
        ctx.viewport.reducedTransparency,
        isDark ? 0.84 : 0.9,
        isDark ? rgba(24, 24, 28, 1) : rgba(255, 255, 255, 1),
      ),
    [ctx.liquidGlass, ctx.theme, ctx.viewport.reducedTransparency, isDark],
  );

  const active = tooltip ?? rendered;
  if (!active) return null;

  const isVisible = tooltip !== null;
  const { left, top } = computeTooltipPosition(active, containerWidth, containerHeight);

  return (
    <Box
      id={isVisible ? `${idPrefix}-tooltip` : undefined}
      ariaLive="polite"
      motion={
        reducedMotion
          ? undefined
          : {
              initial: { x: left, y: top + 6, opacity: 0, scale: 0.94 },
              animate: isVisible
                ? { x: left, y: top, opacity: 1, scale: 1 }
                : { x: left, y: top + 4, opacity: 0, scale: 0.96 },
              durationMs: isVisible ? GLIDE_DURATION_MS : EXIT_DURATION_MS,
              ease: APPLE_EASE,
            }
      }
      style={{
        layout: {
          position: 'absolute',
          inset: reducedMotion ? { left: px(left), top: px(top) } : { left: px(0), top: px(0) },
          zIndex: 20,
          minWidth: px(146),
          maxWidth: px(Math.max(168, Math.min(240, containerWidth - EDGE_PADDING * 2))),
          padding: insets(9, 11),
          overflow: 'hidden',
        },
        material: glassMaterial,
        corners: corners(TOOLTIP_RADIUS, 'superellipse', 1.4),
        border: { width: 0.75, style: 'solid', color: colorToken('materialEdge') },
        shadows: [
          {
            offsetX: 0,
            offsetY: 8,
            blurRadius: 22,
            spreadRadius: -6,
            color: rgba(0, 0, 0, isDark ? 0.46 : 0.14),
          },
        ],
        pointerEvents: 'none',
      }}
    >
      <Stack gapPx={5}>
        <Stack gapPx={1}>
          <Text
            size={10.5}
            weight={600}
            tone="secondary"
            style={{ typography: { maxLines: 1, truncate: true, tabularNums: true } }}
          >
            {active.title}
          </Text>
          {active.subtitle && (
            <Text size={10} tone="muted" style={{ typography: { maxLines: 1, truncate: true } }}>
              {active.subtitle}
            </Text>
          )}
        </Stack>

        <Stack gapPx={4}>
          {active.rows.map((row, idx) => (
            <Stack key={`${row.label}-${idx}`} gapPx={1}>
              <Row align="center" justify="between" gapPx={10}>
                <Row
                  align="center"
                  gapPx={6}
                  style={{ layout: { minWidth: px(0), flexShrink: 1 } }}
                >
                  <Box
                    ariaHidden
                    style={{
                      layout: { width: px(7), height: px(7), flexShrink: 0 },
                      corners: corners(999, 'round'),
                      material: new SolidMaterial(
                        parseColorInput(row.color, ctx.theme.color('accent')),
                      ),
                    }}
                  />
                  <Text
                    size={11}
                    tone={row.active ? 'primary' : 'muted'}
                    weight={row.active ? 600 : 400}
                    style={{ typography: { maxLines: 1, truncate: true } }}
                  >
                    {row.label}
                  </Text>
                </Row>
                <Text
                  size={11.5}
                  weight={600}
                  style={{ typography: { tabularNums: true, whiteSpace: 'nowrap' } }}
                >
                  {row.value}
                </Text>
              </Row>
              {row.secondary && (
                <Text
                  size={9.5}
                  tone="muted"
                  style={{
                    layout: { padding: { left: px(13) } },
                    typography: { tabularNums: true, maxLines: 1, truncate: true },
                  }}
                >
                  {row.secondary}
                </Text>
              )}
            </Stack>
          ))}
        </Stack>

        {active.footer && (
          <Text size={9.5} tone="muted" style={{ typography: { maxLines: 1, truncate: true } }}>
            {active.footer}
          </Text>
        )}
      </Stack>

      {!ctx.viewport.reducedTransparency && (
        <GlassRim preset="control" radiusPx={TOOLTIP_RADIUS} opacity={isDark ? 0.34 : 0.45} />
      )}
    </Box>
  );
}

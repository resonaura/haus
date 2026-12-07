/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import * as React from 'react';
import { colorToken, corners, insets, pct, px, rgba } from '../ir/geometry.js';
import { SolidMaterial } from '../ir/materials.js';
import { useHausUi } from '../primitives/context.js';
import { Box, Divider, Heading, Row, Stack, Text } from '../primitives/elements.js';
import { Card } from '../primitives/kit/card.js';
import type { ChartTooltipPayload, HausChartSpec } from './core/types.js';
import { HausChart } from './haus-chart.js';

export interface ChartCardStat {
  readonly label: string;
  readonly value: string;
  readonly tone?: 'primary' | 'secondary' | 'muted' | 'success' | 'warning' | 'critical';
}

export interface ChartCardProps {
  readonly id?: string;
  readonly title: string;
  readonly subtitle?: string;
  readonly value?: string;
  readonly unit?: string;
  readonly delta?: {
    readonly text: string;
    readonly tone?: 'positive' | 'negative' | 'neutral';
  };
  readonly spec?: HausChartSpec;
  readonly children?: React.ReactNode;
  readonly height?: number;
  readonly variant?: 'plain' | 'glass';
  readonly headerActions?: React.ReactNode;
  readonly toolbar?: React.ReactNode;
  readonly stats?: readonly ChartCardStat[];
  readonly footerNote?: string;
  readonly isLoading?: boolean;
  readonly className?: string;
  readonly onHoverChange?: (tooltip: ChartTooltipPayload | null, index: number | null) => void;
}

/**
 * Apple-Way UI Kit chart card wrapping `<HausChart />` in Haus's canonical `<Card>`
 * frame with tabular KPI readout, delta badge, controls slot, and summary strip.
 */
export function ChartCard({
  id,
  title,
  subtitle,
  value,
  unit,
  delta,
  spec,
  children,
  height = 210,
  variant = 'plain',
  headerActions,
  toolbar,
  stats,
  footerNote,
  isLoading = false,
  className,
  onHoverChange,
}: ChartCardProps): React.ReactElement {
  const { theme } = useHausUi();
  const isDark = theme.mode === 'dark';

  const deltaToneColor =
    delta?.tone === 'positive'
      ? colorToken('success')
      : delta?.tone === 'negative'
        ? colorToken('critical')
        : colorToken('textMuted');

  return (
    <Card
      id={id}
      variant={variant}
      paddingPx={18}
      radiusPx={24}
      className={className}
      style={{ layout: { width: pct(100), gap: px(12) } }}
    >
      <Row align="start" justify="between" gapPx={12} wrap>
        <Stack gapPx={3} style={{ layout: { minWidth: px(0), flexShrink: 1 } }}>
          <Row align="center" gapPx={8} wrap>
            <Heading level={3} size={13.5} weight={600}>
              {title}
            </Heading>
            {delta && (
              <Box
                style={{
                  layout: { padding: insets(2, 7) },
                  material: new SolidMaterial(colorToken('controlFill')),
                  corners: corners(999, 'round'),
                }}
              >
                <Text
                  size={10.5}
                  weight={600}
                  style={{ typography: { color: deltaToneColor, tabularNums: true } }}
                >
                  {delta.text}
                </Text>
              </Box>
            )}
          </Row>
          {subtitle && (
            <Text size={11.5} tone="muted" style={{ typography: { maxLines: 1, truncate: true } }}>
              {subtitle}
            </Text>
          )}
          {value !== undefined && (
            <Row align="end" gapPx={4} style={{ layout: { padding: { top: px(2) } } }}>
              <Text
                size={24}
                weight={700}
                style={{ typography: { tabularNums: true, letterSpacing: -0.02 } }}
              >
                {value}
              </Text>
              {unit && (
                <Text
                  size={12.5}
                  weight={500}
                  tone="muted"
                  style={{ layout: { padding: { bottom: px(3) } } }}
                >
                  {unit}
                </Text>
              )}
            </Row>
          )}
        </Stack>

        {headerActions && <Box style={{ layout: { flexShrink: 0 } }}>{headerActions}</Box>}
      </Row>

      {toolbar && <Box style={{ layout: { width: pct(100) } }}>{toolbar}</Box>}

      <Box style={{ layout: { position: 'relative', width: pct(100) } }}>
        {spec ? (
          <HausChart
            id={id ? `${id}-chart` : undefined}
            {...spec}
            height={height}
            onHoverChange={onHoverChange}
          />
        ) : (
          children
        )}
        {isLoading && (
          <Box
            ariaLive="polite"
            style={{
              layout: {
                position: 'absolute',
                inset: insets(0),
                alignItems: 'center',
                justifyContent: 'center',
                zIndex: 15,
              },
              material: new SolidMaterial(
                isDark ? rgba(18, 18, 22, 0.56) : rgba(255, 255, 255, 0.62),
              ),
              corners: corners(14),
            }}
          >
            <Text size={12} tone="secondary" weight={500}>
              Loading…
            </Text>
          </Box>
        )}
      </Box>

      {stats && stats.length > 0 && (
        <>
          <Divider />
          <Row
            align="center"
            justify="between"
            gapPx={12}
            wrap
            style={{ layout: { width: pct(100) } }}
          >
            {stats.map((stat) => (
              <Stack key={stat.label} gapPx={1}>
                <Text size={10.5} tone="muted">
                  {stat.label}
                </Text>
                <Text
                  size={12.5}
                  weight={600}
                  tone={stat.tone === 'success' || stat.tone === 'warning' ? undefined : stat.tone}
                  style={{
                    typography: {
                      tabularNums: true,
                      ...(stat.tone === 'success'
                        ? { color: colorToken('success') }
                        : stat.tone === 'warning'
                          ? { color: colorToken('warning') }
                          : {}),
                    },
                  }}
                >
                  {stat.value}
                </Text>
              </Stack>
            ))}
          </Row>
        </>
      )}

      {footerNote && (
        <Text size={10.5} tone="muted">
          {footerNote}
        </Text>
      )}
    </Card>
  );
}

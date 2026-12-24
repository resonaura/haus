/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useState, type ReactNode } from 'react';
import { insets, pct, px } from '@kgx/ir';
import { useKgxUi } from '@kgx/ui';
import { Box } from '@kgx/ui';
import { ScrollView } from '@kgx/ui';
import { SCROLL_SHADOW_PRESETS } from '@kgx/host';
import { DashboardGrid } from '../home.js';
import { SceneCard } from '../scene.js';

const DASHBOARD_GRID_GAP_PX = 11;

export function resolveSceneCollectionColumns(viewportWidth: number, columns?: number): number {
  if (columns !== undefined) return Math.max(1, columns);
  return viewportWidth <= 760 ? 2 : viewportWidth <= 1180 ? 3 : 4;
}

/** For the first picture, until the rail is measured. A narrow window has no sidebar. */
function estimateDashboardContentWidth(viewportWidth: number): number {
  const sidebarWidth = viewportWidth <= 760 ? 0 : viewportWidth <= 1180 ? 215 : 232;
  const inset = viewportWidth <= 760 ? 19 : viewportWidth <= 1180 ? 25 : 32;
  return Math.max(240, Math.min(1420, viewportWidth - sidebarWidth) - inset * 2);
}

export function computeSceneRailCardWidth(containerWidth: number, columns: number): number {
  const safeColumns = Math.max(1, columns);
  const available = Math.max(0, containerWidth - (safeColumns - 1) * DASHBOARD_GRID_GAP_PX);
  return Math.floor((available / safeColumns) * 100) / 100;
}

export interface SceneCardCollectionItem {
  readonly entityId: string;
  readonly id?: string;
  readonly name: string;
  readonly title: string;
  readonly room: string;
  readonly icon?: string;
  readonly source?: string;
  readonly colors: readonly string[];
  readonly count: number;
  readonly dark?: boolean;
  readonly active?: boolean;
  readonly match?: boolean;
  readonly applying?: boolean;
  readonly completed?: boolean;
  readonly disabled?: boolean;
  readonly details?: boolean;
  readonly menuOpen?: boolean;
  readonly options?: ReactNode;
  readonly onContextOptions?: () => void;
  readonly onActivate: () => void;
}

/**
 * Unified scene card layout shared 1:1 across Electron and GPUIX:
 * - `horizontal = true`: horizontal-scrolling rail whose cards match the exact column width and `11px` gap of `DashboardGrid` devices & cameras.
 * - `horizontal = false`: responsive multi-column `DashboardGrid` for the Scenes library and Hidden views.
 */
export function SceneCardCollection({
  items,
  horizontal = false,
  columns,
  showAccessoryCount = true,
  scrollId = 'home-scenes-rail',
}: {
  readonly items: readonly SceneCardCollectionItem[];
  readonly horizontal?: boolean;
  readonly columns?: number;
  readonly showAccessoryCount?: boolean;
  readonly scrollId?: string;
}) {
  const { viewport } = useKgxUi();
  const resolvedColumns = resolveSceneCollectionColumns(viewport.width, columns);
  const [measuredWidth, setMeasuredWidth] = useState(0);

  if (horizontal) {
    const railWidth =
      measuredWidth > 0 ? measuredWidth : estimateDashboardContentWidth(viewport.width);
    const cardWidth = computeSceneRailCardWidth(railWidth, resolvedColumns);

    return (
      <Box
        onLayout={({ width }) => {
          if (width > 0 && Math.abs(measuredWidth - width) > 0.25) setMeasuredWidth(width);
        }}
        style={{ layout: { width: pct(100), minWidth: px(0) } }}
      >
        <ScrollView
          id={scrollId}
          scrollId={scrollId}
          className="mood-scroll"
          orientation="horizontal"
          shadowSizePx={SCROLL_SHADOW_PRESETS.rail}
          hideScrollBar
          style={{
            layout: {
              display: 'flex',
              direction: 'row',
              alignItems: 'stretch',
              gap: px(DASHBOARD_GRID_GAP_PX),
              width: pct(100),
              minWidth: px(0),
              padding: insets(2, 0, 6, 0),
            },
          }}
        >
          {items.map((item) => {
            const { entityId, ...cardProps } = item;
            return (
              <Box
                key={entityId}
                style={{
                  layout: {
                    width: px(cardWidth),
                    minWidth: px(cardWidth),
                    flexShrink: 0,
                    display: 'flex',
                    direction: 'column',
                  },
                }}
              >
                <SceneCard {...cardProps} showAccessoryCount={showAccessoryCount} />
              </Box>
            );
          })}
        </ScrollView>
      </Box>
    );
  }

  return (
    <DashboardGrid columns={resolvedColumns}>
      {items.map((item) => {
        const { entityId, ...cardProps } = item;
        return <SceneCard key={entityId} {...cardProps} showAccessoryCount={showAccessoryCount} />;
      })}
    </DashboardGrid>
  );
}

/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import type { ReactNode } from 'react';
import { colorToken, corners, insets, pct, rgba } from '../../../ir/geometry.js';
import { SolidMaterial } from '../../../ir/materials.js';
import { useHausUi } from '../../../primitives/context.js';
import { Box, HausSpinner, Row, Stack, Text } from '../../../primitives/index.js';
import { resolveColorToCss } from '../../../renderers/contract.js';
import { UiIcon } from '../../icon.js';

export interface DeviceControlSurfaceProps {
  readonly availability?: 'available' | 'unavailable' | 'unknown';
  readonly readOnly?: boolean;
  readonly loading?: boolean;
  readonly pending?: boolean;
  readonly error?: string | null;
  readonly children: ReactNode;
  readonly footer?: ReactNode;
}

/**
 * Shared single-surface shell for device controls inside Haus dialogs and sheets.
 * Centralizes connectivity, read-only, loading, and error feedback without stacking cards.
 */
export function DeviceControlSurface({
  availability = 'available',
  readOnly = false,
  loading = false,
  pending = false,
  error,
  children,
  footer,
}: DeviceControlSurfaceProps) {
  const { theme } = useHausUi();
  const secondaryInk = resolveColorToCss(colorToken('textSecondary'), theme, false);
  const statusBanner =
    availability === 'unavailable'
      ? {
          tone: 'critical' as const,
          icon: 'alert-circle' as const,
          text: 'Device is unreachable. Controls return when it reconnects.',
        }
      : availability === 'unknown'
        ? {
            tone: 'muted' as const,
            icon: 'alert-circle' as const,
            text: 'Waiting for initial device state…',
          }
        : readOnly
          ? {
              tone: 'muted' as const,
              icon: 'lock-keyhole' as const,
              text: 'This device is in read-only mode.',
            }
          : null;

  return (
    <Stack gapPx={16} style={{ layout: { width: pct(100) } }}>
      {statusBanner && (
        <Row
          gapPx={8}
          align="center"
          style={{
            layout: { width: pct(100), padding: insets(9, 12) },
            material: new SolidMaterial(
              statusBanner.tone === 'critical'
                ? rgba(235, 78, 72, 0.14)
                : colorToken('surfaceSecondary'),
            ),
            border: { width: 1, color: colorToken('borderSubtle') },
            corners: corners(12),
          }}
        >
          <UiIcon name={statusBanner.icon} size={14} color={secondaryInk} />
          <Text size={12} tone={statusBanner.tone} style={{ layout: { flexGrow: 1 } }}>
            {statusBanner.text}
          </Text>
        </Row>
      )}

      {error && (
        <Row
          gapPx={8}
          align="center"
          style={{
            layout: { width: pct(100), padding: insets(9, 12) },
            material: new SolidMaterial(rgba(235, 78, 72, 0.14)),
            border: { width: 1, color: rgba(235, 78, 72, 0.28) },
            corners: corners(12),
          }}
        >
          <UiIcon name="alert-circle" size={14} color="rgb(235, 78, 72)" />
          <Text size={12} tone="critical" style={{ layout: { flexGrow: 1 } }}>
            {error}
          </Text>
        </Row>
      )}

      {(loading || pending) && (
        <Row gapPx={8} align="center">
          <HausSpinner size={14} />
          <Text size={11.5} tone="muted">
            {loading ? 'Loading state…' : 'Syncing with device…'}
          </Text>
        </Row>
      )}

      <Box style={{ layout: { width: pct(100) } }}>{children}</Box>

      {footer && <Box style={{ layout: { width: pct(100) } }}>{footer}</Box>}
    </Stack>
  );
}

/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import {
  Box,
  HaDeviceChart,
  Text,
  formatChartNumber,
  type HaEntityChartDescriptor,
} from '@haus/ui';
import { numericState, type HistoryPoint } from '@haus/core/transport';

export function DeviceHistoryChart({
  entity,
  points,
  from,
  to,
  unit,
  precision = 1,
}: {
  entity?: HaEntityChartDescriptor;
  points: HistoryPoint[];
  from: number;
  to: number;
  unit: string;
  precision?: number;
}) {
  if (points.length === 0) return null;

  const numericValues = points
    .map((p) => numericState(p.state))
    .filter((v): v is number => v !== undefined);
  const low = numericValues.length > 0 ? Math.min(...numericValues) : undefined;
  const high = numericValues.length > 0 ? Math.max(...numericValues) : undefined;
  const descriptor: HaEntityChartDescriptor = entity ?? {
    entityId: 'sensor.history',
    unit,
    precision,
  };

  return (
    <Box className="device-history-chart" role="group" ariaLabel="Explore measurement history">
      {low !== undefined && high !== undefined && (
        <Box className="history-chart-summary">
          <Text>
            Lowest
            <Text semantic="strong">{formatChartNumber(low, { precision, unit })}</Text>
          </Text>
          <Text>
            Highest
            <Text semantic="strong">{formatChartNumber(high, { precision, unit })}</Text>
          </Text>
        </Box>
      )}
      <HaDeviceChart
        entity={descriptor}
        history={points}
        from={from}
        to={to}
        height={200}
        showControls
      />
    </Box>
  );
}

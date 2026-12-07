/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import { memo } from 'react';
import { ServerSparkline } from '@haus/ui';
import type { ResourceSample } from '@haus/core/servers';

/** Continuous 60fps rolling server telemetry sparkline shared 1:1 with GPUIX via `@haus/ui`. */
export const ResourceSparkline = memo(function ResourceSparkline({
  history,
  field,
}: {
  history: ResourceSample[];
  field: 'cpu' | 'memory' | 'swap';
}) {
  return <ServerSparkline history={history} field={field} className="server-sparkline" />;
});

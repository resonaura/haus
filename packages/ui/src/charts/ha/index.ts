/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

export {
  HA_ATTRIBUTE_HISTORY_DOMAINS,
  entityDomain,
  formatHaStateLabel,
  resolveHaEntityChartProfile,
  type HaChartPresentation,
  type HaChartProfile,
  type HaEntityChartDescriptor,
} from './profiles.js';
export {
  buildHaHistoryChartSpec,
  buildHaStatisticsChartSpec,
  buildTimelineSegments,
  type HaChartTransformOptions,
  type HaHistorySample,
  type HaStatisticSample,
} from './transform.js';

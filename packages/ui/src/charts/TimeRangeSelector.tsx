/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import React from 'react';
import { SegmentedControl } from '../primitives/kit/segments.js';
import type { TimeRangePreset } from './types.js';
import { PRESET_LABELS } from './time-range.js';

export interface TimeRangeSelectorProps {
  readonly selected: TimeRangePreset;
  readonly onChange: (preset: TimeRangePreset) => void;
  readonly presets?: readonly TimeRangePreset[];
  readonly className?: string;
}

const DEFAULT_PRESETS: readonly TimeRangePreset[] = ['1h', '24h', '7d', '30d', '1y'];

export const TimeRangeSelector: React.FC<TimeRangeSelectorProps> = ({
  selected,
  onChange,
  presets = DEFAULT_PRESETS,
  className = '',
}) => (
  <SegmentedControl<TimeRangePreset>
    size="sm"
    aria-label="Time range"
    className={`haus-time-range-selector ${className}`.trim()}
    value={selected}
    items={presets.map((preset) => ({
      value: preset,
      label: PRESET_LABELS[preset],
    }))}
    onValueChange={onChange}
  />
);

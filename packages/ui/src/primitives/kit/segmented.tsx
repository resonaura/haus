/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import * as React from 'react';
import type { PersistentBarGlassConfig } from '../../ir/liquid-glass-shader.js';
import type { UiStyleSpec } from '../../ir/node.js';
import type { ControlSize } from '../../tokens/controls.js';
import { SegmentsEngine } from './segments.js';

export interface SegmentedControlItem<T extends string = string> {
  readonly value: T;
  readonly label: React.ReactNode;
  readonly testId?: string;
  readonly disabled?: boolean;
}

export interface SegmentedControlProps<T extends string = string> {
  readonly id?: string;
  readonly items?: readonly SegmentedControlItem<T>[];
  readonly options?: readonly SegmentedControlItem<T>[];
  readonly value?: T | null;
  readonly defaultValue?: T | null;
  readonly size?: ControlSize;
  /** Enables a theme- and blur-aware frosted glass backdrop beneath segmented controls. */
  readonly backdropBlur?: boolean;
  /** Optional Liquid Glass / blur settings override (defaults to `HausUiProvider.liquidGlass`). */
  readonly liquidGlass?: PersistentBarGlassConfig;
  readonly 'aria-label'?: string;
  readonly className?: string;
  readonly style?: UiStyleSpec;
  readonly onChange?: (value: T) => void;
  readonly onValueChange?: (value: T) => void;
}

export function SegmentedControl<T extends string = string>({
  items,
  options,
  onChange,
  onValueChange,
  ...rest
}: SegmentedControlProps<T>): React.ReactElement {
  const resolvedItems = items ?? options ?? [];
  const handleSelect = React.useCallback(
    (val: T) => {
      onChange?.(val);
      onValueChange?.(val);
    },
    [onChange, onValueChange],
  );
  return (
    <SegmentsEngine<T>
      {...rest}
      kind="segmented"
      items={resolvedItems}
      onValueChange={handleSelect}
    />
  );
}

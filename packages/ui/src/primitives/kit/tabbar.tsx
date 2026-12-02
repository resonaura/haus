/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import * as React from 'react';
import type { UiStyleSpec } from '../../ir/node.js';
import { SegmentsEngine } from './segments.js';

export interface TabBarItem<T extends string = string> {
  readonly value: T;
  readonly label: React.ReactNode;
  readonly icon?: React.ReactNode;
  readonly href?: string;
  readonly testId?: string;
  readonly disabled?: boolean;
}

export interface TabBarProps<T extends string = string> {
  readonly id?: string;
  readonly items: readonly TabBarItem<T>[];
  readonly value?: T | null;
  readonly defaultValue?: T | null;
  readonly 'aria-label'?: string;
  readonly className?: string;
  readonly style?: UiStyleSpec;
  readonly onChange?: (value: T) => void;
  readonly onValueChange?: (value: T) => void;
}

export function TabBar<T extends string = string>({
  onChange,
  onValueChange,
  ...rest
}: TabBarProps<T>): React.ReactElement {
  const handleSelect = React.useCallback(
    (val: T) => {
      onChange?.(val);
      onValueChange?.(val);
    },
    [onChange, onValueChange],
  );
  return <SegmentsEngine<T> {...rest} kind="tab-bar" onValueChange={handleSelect} />;
}

export const HausTabBar = TabBar;

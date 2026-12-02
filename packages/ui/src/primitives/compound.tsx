/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import * as React from 'react';
import { pct, px } from '../ir/geometry.js';
import type { UiStyleSpec } from '../ir/node.js';
import { sliderStyles } from '../styles/controls.js';
import { composeStyles } from '../styles/sheet.js';
import { useHausStyles } from './context.js';
import { Box, RangeInput, Stack, Text } from './elements.js';
import { SegmentedControl } from './kit/segments.js';
import { HausSlider } from './kit/slider.js';

interface TabsRegistration {
  readonly id: string;
  readonly label: React.ReactNode;
}

interface TabsCtx {
  readonly selectedKey: string;
  readonly onSelect: (key: string) => void;
}

const TabsContext = React.createContext<TabsCtx | null>(null);

function collectTabItems(children: React.ReactNode): readonly TabsRegistration[] {
  const collected: TabsRegistration[] = [];
  React.Children.forEach(children, (child) => {
    if (!React.isValidElement(child)) return;
    const props = child.props as { id?: unknown; children?: React.ReactNode };
    if (typeof props.id === 'string') {
      collected.push({ id: props.id, label: props.children });
    }
  });
  return collected;
}

function TabsRoot({
  selectedKey,
  defaultSelectedKey = '',
  className,
  style,
  onSelectionChange,
  children,
}: {
  readonly selectedKey?: string;
  readonly defaultSelectedKey?: string;
  readonly className?: string;
  readonly style?: UiStyleSpec;
  readonly onSelectionChange?: (key: string) => void;
  readonly children?: React.ReactNode;
}): React.ReactElement {
  const [internal, setInternal] = React.useState(defaultSelectedKey);
  const current = selectedKey ?? internal;
  const onSelect = React.useCallback(
    (key: string) => {
      if (selectedKey === undefined) setInternal(key);
      onSelectionChange?.(key);
    },
    [selectedKey, onSelectionChange],
  );
  return (
    <TabsContext.Provider value={{ selectedKey: current, onSelect }}>
      <Stack className={['tabs', className].filter(Boolean).join(' ')} gapPx={12} style={style}>
        {children}
      </Stack>
    </TabsContext.Provider>
  );
}

function TabsListContainer({
  className,
  children,
}: {
  readonly className?: string;
  readonly children?: React.ReactNode;
}): React.ReactElement {
  return (
    <Box className={['tabs__list-container', className].filter(Boolean).join(' ')}>{children}</Box>
  );
}

function TabsList({
  'aria-label': ariaLabel,
  className,
  children,
}: {
  readonly 'aria-label'?: string;
  readonly className?: string;
  readonly children?: React.ReactNode;
}): React.ReactElement {
  const ctx = React.useContext(TabsContext);
  const items = collectTabItems(children);
  if (ctx && items.length > 0) {
    return (
      <SegmentedControl
        aria-label={ariaLabel}
        className={['tabs__list', className].filter(Boolean).join(' ')}
        value={ctx.selectedKey}
        items={items.map((item) => ({ value: item.id, label: item.label }))}
        onChange={ctx.onSelect}
      />
    );
  }
  return (
    <Box role="tablist" ariaLabel={ariaLabel} className={className}>
      {children}
    </Box>
  );
}

function TabsTab({
  id: _id,
  children,
}: {
  readonly id: string;
  readonly className?: string;
  readonly children?: React.ReactNode;
}): React.ReactElement {
  return <>{children}</>;
}

function TabsIndicator(): React.ReactElement | null {
  return null;
}

function TabsPanel({
  id,
  className,
  children,
}: {
  readonly id: string;
  readonly className?: string;
  readonly children?: React.ReactNode;
}): React.ReactElement | null {
  const ctx = React.useContext(TabsContext);
  if (ctx && ctx.selectedKey !== id) return null;
  return (
    <Box role="tabpanel" className={['tabs__panel', className].filter(Boolean).join(' ')}>
      {children}
    </Box>
  );
}

/**
 * Compound adapter-backed Tabs (`HausTabsView.ListContainer`, `.List`, `.Tab`, `.Indicator`, `.Panel`)
 * — ZERO direct HTML tags.
 */
export const HausTabsView = Object.assign(TabsRoot, {
  ListContainer: TabsListContainer,
  List: TabsList,
  Tab: TabsTab,
  Indicator: TabsIndicator,
  Panel: TabsPanel,
});

interface SliderCtx {
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly ratioPct: number;
  readonly vertical: boolean;
  readonly disabled: boolean;
  readonly ariaLabel?: string;
  readonly onChange?: (value: number) => void;
  readonly onChangeEnd?: (value: number) => void;
}

const SliderContext = React.createContext<SliderCtx | null>(null);

export interface HausRangeSliderProps {
  readonly value?: number | number[];
  readonly defaultValue?: number | number[];
  readonly minValue?: number;
  readonly maxValue?: number;
  readonly step?: number;
  readonly orientation?: 'horizontal' | 'vertical';
  readonly isDisabled?: boolean;
  readonly className?: string;
  readonly 'aria-label'?: string;
  readonly style?: UiStyleSpec;
  readonly onChange?: (value: number) => void;
  readonly onChangeEnd?: (value: number) => void;
  readonly children?: React.ReactNode;
}

function RangeSliderRoot({
  value,
  defaultValue,
  minValue = 0,
  maxValue = 100,
  step = 1,
  orientation = 'horizontal',
  isDisabled = false,
  className,
  'aria-label': ariaLabel,
  style,
  onChange,
  onChangeEnd,
  children,
}: HausRangeSliderProps): React.ReactElement {
  const raw = Array.isArray(value)
    ? (value[0] ?? minValue)
    : (value ?? (Array.isArray(defaultValue) ? defaultValue[0] : defaultValue) ?? minValue);
  const clamped = Math.max(minValue, Math.min(maxValue, raw));
  const span = Math.max(1e-9, maxValue - minValue);
  const ratioPct = ((clamped - minValue) / span) * 100;
  const vertical = orientation === 'vertical';
  const styles = useHausStyles(sliderStyles, { ratioPct, disabled: isDisabled });

  return (
    <SliderContext.Provider
      value={{
        value: clamped,
        min: minValue,
        max: maxValue,
        step,
        ratioPct,
        vertical,
        disabled: isDisabled,
        ariaLabel,
        onChange,
        onChangeEnd,
      }}
    >
      <Box
        className={['slider', vertical ? 'is-vertical' : '', className].filter(Boolean).join(' ')}
        style={composeStyles(styles.root, style)}
        dataKind="slider"
      >
        {children}
      </Box>
    </SliderContext.Provider>
  );
}

function RangeSliderTrack({
  className,
  children,
}: {
  readonly className?: string;
  readonly children?: React.ReactNode;
}): React.ReactElement {
  const ctx = React.useContext(SliderContext);
  const styles = useHausStyles(sliderStyles, {
    ratioPct: ctx?.ratioPct ?? 0,
    disabled: ctx?.disabled,
  });

  if (ctx?.vertical) {
    return (
      <Box
        className={['slider__track', className].filter(Boolean).join(' ')}
        style={composeStyles(styles.trackHost, {
          layout: { width: px(48), height: px(160), justifyContent: 'center' },
        })}
      >
        <Box style={composeStyles(styles.track, { layout: { width: px(32), height: pct(100) } })}>
          {children}
        </Box>
        <RangeInput
          ariaLabel={ctx.ariaLabel}
          value={ctx.value}
          min={ctx.min}
          max={ctx.max}
          step={ctx.step}
          disabled={ctx.disabled}
          onChange={ctx.onChange}
          onChangeEnd={ctx.onChangeEnd}
        />
      </Box>
    );
  }

  return (
    <HausSlider
      className={['slider__track', className].filter(Boolean).join(' ')}
      aria-label={ctx?.ariaLabel}
      value={ctx?.value ?? 0}
      min={ctx?.min ?? 0}
      max={ctx?.max ?? 100}
      step={ctx?.step ?? 1}
      disabled={ctx?.disabled}
      onChange={ctx?.onChange}
      onChangeEnd={ctx?.onChangeEnd}
    />
  );
}

function RangeSliderFill(): React.ReactElement | null {
  const ctx = React.useContext(SliderContext);
  const styles = useHausStyles(sliderStyles, {
    ratioPct: ctx?.ratioPct ?? 0,
    disabled: ctx?.disabled,
  });
  if (!ctx?.vertical) return null;
  return (
    <Box
      className="slider__fill"
      style={composeStyles(styles.fill, {
        layout: {
          position: 'absolute',
          inset: { bottom: px(0), left: px(0), right: px(0) },
          width: pct(100),
          minWidth: px(0),
          height: pct(ctx.ratioPct),
          padding: undefined,
        },
      })}
    />
  );
}

function RangeSliderThumb(): React.ReactElement | null {
  return null;
}

function RangeSliderOutput({
  className,
  children,
}: {
  readonly className?: string;
  readonly children?: React.ReactNode;
}): React.ReactElement {
  return (
    <Text
      className={['slider__output', className].filter(Boolean).join(' ')}
      mono
      size={12}
      tone="muted"
    >
      {children}
    </Text>
  );
}

function RangeSliderMarks(): React.ReactElement | null {
  return null;
}

/**
 * Compound adapter-backed Slider (`HausRangeSlider.Track`, `.Fill`, `.Thumb`, `.Output`, `.Marks`)
 * — ZERO direct HTML tags.
 */
export const HausRangeSlider = Object.assign(RangeSliderRoot, {
  Root: RangeSliderRoot,
  Track: RangeSliderTrack,
  Fill: RangeSliderFill,
  Thumb: RangeSliderThumb,
  Output: RangeSliderOutput,
  Marks: RangeSliderMarks,
});

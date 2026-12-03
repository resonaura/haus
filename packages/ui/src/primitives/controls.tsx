/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import * as React from 'react';
import type { PersistentBarGlassConfig } from '../ir/liquid-glass-shader.js';
import type { UiStyleSpec } from '../ir/node.js';
import { buttonStyles, type HausButtonVariant, type HausControlSize } from '../styles/controls.js';
import { composeStyles } from '../styles/sheet.js';
import { useHausStyles } from './context.js';
import { Box, Pressable, Stack } from './elements.js';
import { ModalControlSizeContext } from './kit/controllable.js';
import { SegmentedControl, type SegmentedControlItem } from './kit/segments.js';
import { HausSlider, type SliderProps } from './kit/slider.js';
import { HausSwitch, type SwitchProps } from './kit/switch.js';
import { HausSpinner } from './spinner.js';

export type HausSwitchProps = SwitchProps;
export type HausSliderProps = SliderProps;
export { HausSwitch, HausSlider };

export interface HausButtonProps {
  readonly deviceAction?: import('../controls/haptics.js').DeviceHapticAction;
  readonly id?: string;
  readonly label?: string;
  readonly variant?: HausButtonVariant;
  readonly size?: HausControlSize;
  readonly type?: 'button' | 'submit' | 'reset';
  readonly form?: string;
  readonly disabled?: boolean;
  readonly isDisabled?: boolean;
  readonly isPending?: boolean;
  readonly loading?: boolean;
  readonly isIconOnly?: boolean;
  readonly fullWidth?: boolean;
  readonly title?: string;
  readonly 'aria-label'?: string;
  readonly 'aria-pressed'?: boolean;
  readonly 'aria-expanded'?: boolean;
  readonly 'aria-controls'?: string;
  readonly ref?: React.Ref<unknown>;
  readonly className?: string;
  readonly style?: UiStyleSpec;
  readonly onPress?: () => void;
  readonly onClick?: () => void;
  readonly children?: React.ReactNode;
}

export function HausButton({
  deviceAction,
  id,
  label,
  variant = 'primary',
  size: explicitSize,
  type = 'button',
  form,
  disabled,
  isDisabled,
  isPending,
  loading,
  isIconOnly,
  fullWidth,
  title,
  'aria-label': ariaLabel,
  'aria-pressed': ariaPressed,
  'aria-expanded': ariaExpanded,
  'aria-controls': ariaControls,
  ref,
  className,
  style,
  onPress,
  onClick,
  children,
}: HausButtonProps): React.ReactElement {
  const modalSize = React.useContext(ModalControlSizeContext);
  const size = explicitSize ?? modalSize ?? 'md';
  const busy = Boolean(isPending ?? loading);
  const effectiveDisabled = Boolean(disabled ?? isDisabled ?? busy);
  const styles = useHausStyles(buttonStyles, {
    variant,
    size,
    disabled: Boolean(disabled ?? isDisabled),
    fullWidth,
    isIconOnly,
  });

  return (
    <Pressable
      deviceAction={deviceAction}
      id={id}
      type={type}
      form={form}
      className={className}
      title={title}
      ariaBusy={busy || undefined}
      ariaLabel={ariaLabel ?? label}
      ariaPressed={ariaPressed}
      ariaExpanded={ariaExpanded}
      ariaControls={ariaControls}
      pressableRef={ref}
      disabled={effectiveDisabled}
      dataKind="button"
      dataVariant={variant}
      style={composeStyles(styles.root, style)}
      onActivate={() => {
        onClick?.();
        onPress?.();
      }}
    >
      {busy && <HausSpinner size={size === 'sm' ? 14 : 16} />}
      {isIconOnly && busy ? null : (children ?? label)}
    </Pressable>
  );
}

export interface HausSegmentedOption<T extends string = string> {
  readonly value: T;
  readonly label: string;
  readonly disabled?: boolean;
}

export interface HausSegmentedControlProps<T extends string = string> {
  readonly id?: string;
  readonly value: T;
  readonly options: readonly HausSegmentedOption<T>[];
  readonly size?: HausControlSize;
  /** Enables a theme- and blur-aware frosted glass backdrop beneath segmented controls. */
  readonly backdropBlur?: boolean;
  /** Optional Liquid Glass / blur settings override (defaults to `HausUiProvider.liquidGlass`). */
  readonly liquidGlass?: PersistentBarGlassConfig;
  readonly 'aria-label'?: string;
  readonly className?: string;
  readonly style?: UiStyleSpec;
  readonly onChange: (value: T) => void;
}

export function HausSegmentedControl<T extends string = string>({
  id,
  value,
  options,
  size,
  backdropBlur,
  liquidGlass,
  'aria-label': ariaLabel,
  className,
  style,
  onChange,
}: HausSegmentedControlProps<T>): React.ReactElement {
  return (
    <SegmentedControl<T>
      id={id}
      value={value}
      size={size}
      backdropBlur={backdropBlur}
      liquidGlass={liquidGlass}
      items={options as readonly SegmentedControlItem<T>[]}
      aria-label={ariaLabel}
      className={className}
      style={style}
      onChange={onChange}
    />
  );
}

export interface HausTabItem {
  readonly key: string;
  readonly label: string;
  readonly icon?: React.ReactNode;
  readonly disabled?: boolean;
  readonly content?: React.ReactNode;
}

export interface HausTabsProps {
  readonly id?: string;
  readonly items: readonly HausTabItem[];
  readonly selectedKey?: string;
  readonly defaultSelectedKey?: string;
  readonly 'aria-label'?: string;
  readonly className?: string;
  readonly style?: UiStyleSpec;
  readonly onSelectionChange?: (key: string) => void;
}

export function HausTabs({
  id,
  items,
  selectedKey,
  defaultSelectedKey,
  'aria-label': ariaLabel,
  className,
  style,
  onSelectionChange,
}: HausTabsProps): React.ReactElement {
  const [internalKey, setInternalKey] = React.useState(defaultSelectedKey ?? items[0]?.key ?? '');
  const activeKey = selectedKey ?? internalKey;
  const activeItem = items.find((item) => item.key === activeKey) ?? items[0];

  const select = (key: string) => {
    if (selectedKey === undefined) setInternalKey(key);
    onSelectionChange?.(key);
  };

  return (
    <Stack id={id} className={className} gapPx={12} style={style}>
      <SegmentedControl
        id={id ? `${id}-tabs` : undefined}
        aria-label={ariaLabel}
        value={activeKey}
        items={items.map((item) => ({
          value: item.key,
          label: item.label,
          disabled: item.disabled,
        }))}
        onChange={select}
      />
      {activeItem?.content !== undefined && (
        <Box role="tabpanel" ariaLabel={activeItem.label}>
          {activeItem.content}
        </Box>
      )}
    </Stack>
  );
}

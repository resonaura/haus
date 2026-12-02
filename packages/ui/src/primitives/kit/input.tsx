/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import * as React from 'react';
import { colorToken, corners, insets, pct, px, transparentColor } from '../../ir/geometry.js';
import { SolidMaterial } from '../../ir/materials.js';
import type { UiStyleSpec } from '../../ir/node.js';
import type { HostKeyEvent, HostTextInputProps } from '../../renderers/host.js';
import { composeStyles } from '../../styles/sheet.js';
import {
  CONTROL_SIZES,
  createGlassSurfaceMaterial,
  type ControlSize,
} from '../../tokens/controls.js';
import { useHausUi } from '../context.js';
import { Box, Pressable, TextInput, VectorGraphic } from '../elements.js';
import { GlassRim } from '../glass-rim.js';
import { GlassWithinContext, useControlSize, useControllable } from './controllable.js';

export interface InputProps {
  readonly id?: string;
  readonly name?: string;
  readonly value?: string;
  readonly defaultValue?: string;
  readonly type?: HostTextInputProps['inputType'];
  readonly placeholder?: string;
  readonly icon?: React.ReactNode;
  readonly trailing?: React.ReactNode;
  readonly clearable?: boolean;
  readonly disabled?: boolean;
  readonly readOnly?: boolean;
  readonly required?: boolean;
  readonly autoFocus?: boolean;
  readonly maxLength?: number;
  readonly spellCheck?: boolean;
  readonly size?: ControlSize;
  readonly role?: string;
  readonly 'aria-label'?: string;
  readonly 'aria-expanded'?: boolean;
  readonly 'aria-controls'?: string;
  readonly 'aria-activedescendant'?: string;
  readonly 'aria-autocomplete'?: 'none' | 'inline' | 'list' | 'both';
  readonly className?: string;
  readonly style?: UiStyleSpec;
  readonly onChange?: (value: string) => void;
  readonly onValueChange?: (value: string) => void;
  readonly onSubmit?: () => void;
  readonly onFocus?: () => void;
  readonly onBlur?: () => void;
  readonly onKeyDown?: (event: HostKeyEvent) => void;
}

const CLEAR_DISC_PATH = [
  {
    d: 'M8 1a7 7 0 1 0 0 14A7 7 0 0 0 8 1ZM8 8.99l1.8 1.8.99-.99L8.99 8l1.8-1.8-.99-.99L8 7.01l-1.8-1.8-.99.99L7.01 8l-1.8 1.8.99.99Z',
    fill: 'currentColor',
  },
] as const;

export function Input({
  id,
  name,
  value: controlled,
  defaultValue = '',
  type = 'text',
  placeholder,
  icon,
  trailing,
  clearable,
  disabled = false,
  readOnly = false,
  required = false,
  autoFocus = false,
  maxLength,
  spellCheck,
  size: explicitSize,
  role,
  'aria-label': ariaLabel,
  'aria-expanded': ariaExpanded,
  'aria-controls': ariaControls,
  'aria-activedescendant': ariaActiveDescendant,
  'aria-autocomplete': ariaAutoComplete,
  className,
  style,
  onChange,
  onValueChange,
  onSubmit,
  onFocus,
  onBlur,
  onKeyDown,
}: InputProps): React.ReactElement {
  const ctx = useHausUi();
  const within = React.useContext(GlassWithinContext);
  const size = useControlSize(explicitSize, 'lg');
  const dim = CONTROL_SIZES[size];
  const emit = React.useCallback(
    (next: string) => {
      onChange?.(next);
      onValueChange?.(next);
    },
    [onChange, onValueChange],
  );
  const [value, setValue] = useControllable(controlled, defaultValue, emit);
  const pointerPressedRef = React.useRef(false);
  const [focusRing, setFocusRing] = React.useState(false);

  const showClear = Boolean((clearable ?? type === 'search') && value.length > 0 && !disabled);

  return (
    <Box
      className={className}
      dataKind="input-field"
      onPointerDownCapture={() => {
        pointerPressedRef.current = true;
      }}
      style={composeStyles(
        {
          layout: {
            position: 'relative',
            display: 'flex',
            direction: 'row',
            alignItems: 'center',
            gap: px(10),
            width: pct(100),
            maxWidth: px(360),
            height: px(dim.height),
            padding: insets(0, dim.padX),
            overflow: 'hidden',
          },
          material: createGlassSurfaceMaterial(ctx.theme, {
            variant: within ? 'within' : 'field',
            rimPreset: 'none',
            reducedTransparency: ctx.viewport.reducedTransparency,
          }),
          corners: corners(999, 'round'),
          border: focusRing
            ? { width: 2, style: 'solid', color: colorToken('focusRing') }
            : { width: 0.5, style: 'solid', color: colorToken('materialEdge') },
          typography: { color: disabled ? colorToken('placeholder') : colorToken('textPrimary') },
        },
        style,
      )}
    >
      {icon != null && (
        <Box
          ariaHidden
          style={{
            layout: {
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: px(16),
              height: px(16),
              flexShrink: 0,
            },
            typography: { color: colorToken('placeholder') },
            opacity: disabled ? 0.5 : 0.8,
            pointerEvents: 'none',
          }}
        >
          {icon}
        </Box>
      )}
      <TextInput
        id={id}
        name={name}
        value={value}
        inputType={type}
        placeholder={placeholder}
        disabled={disabled}
        readOnly={readOnly}
        required={required}
        autoFocus={autoFocus}
        maxLength={maxLength}
        spellCheck={spellCheck}
        role={role}
        ariaLabel={ariaLabel}
        ariaExpanded={ariaExpanded}
        ariaControls={ariaControls}
        ariaActiveDescendant={ariaActiveDescendant}
        ariaAutoComplete={ariaAutoComplete}
        onChange={setValue}
        onSubmit={onSubmit}
        onKeyDown={onKeyDown}
        onFocus={() => {
          setFocusRing(!pointerPressedRef.current);
          pointerPressedRef.current = false;
          onFocus?.();
        }}
        onBlur={() => {
          setFocusRing(false);
          pointerPressedRef.current = false;
          onBlur?.();
        }}
        style={{
          layout: { flexGrow: 1, minWidth: px(0), height: pct(100), padding: insets(0) },
          material: new SolidMaterial(transparentColor),
          border: { width: 0, style: 'none', color: transparentColor },
          typography: {
            size: dim.fontSize,
            color: disabled ? colorToken('placeholder') : colorToken('textPrimary'),
          },
        }}
      />
      {trailing != null && trailing !== false && (
        <Box
          style={{
            layout: {
              display: 'flex',
              direction: 'row',
              alignItems: 'center',
              gap: px(6),
              flexShrink: 0,
            },
            typography: { size: 12, color: colorToken('placeholder') },
          }}
        >
          {trailing}
        </Box>
      )}
      {showClear && (
        <Pressable
          ariaLabel="Clear"
          onActivate={() => setValue('')}
          style={{
            layout: {
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: px(28),
              height: px(Math.min(28, dim.height)),
              margin: insets(0, -8, 0, 0),
              padding: insets(0),
              flexShrink: 0,
            },
            material: new SolidMaterial(transparentColor),
            corners: corners(999, 'round'),
            border: { width: 0, style: 'none', color: transparentColor },
            typography: { color: colorToken('placeholder') },
            cursor: 'pointer',
            states: { pressed: { textColor: colorToken('textPrimary') } },
          }}
        >
          <VectorGraphic
            viewWidth={16}
            viewHeight={16}
            width={14}
            height={14}
            paths={CLEAR_DISC_PATH}
            ariaHidden
          />
        </Pressable>
      )}
      {!ctx.viewport.reducedTransparency && (
        <GlassRim preset="pill" radiusPx={Math.round(dim.height / 2)} opacity={0.52} />
      )}
    </Box>
  );
}

export const HausInput = Input;

export type SearchFieldProps = Omit<InputProps, 'type'>;

const MAGNIFIER_CIRCLES = [
  { cx: 7, cy: 7.25, r: 4.6, stroke: 'currentColor', fill: 'none' },
] as const;
const MAGNIFIER_PATHS = [{ d: 'm10.4 10.65 3.1 3.1' }] as const;

export function SearchField({
  icon,
  placeholder = 'Search',
  clearable = true,
  ...rest
}: SearchFieldProps): React.ReactElement {
  const defaultIcon = (
    <VectorGraphic
      viewWidth={16}
      viewHeight={16}
      width={16}
      height={16}
      stroke="currentColor"
      strokeWidth={1.35}
      strokeLinecap="round"
      circles={MAGNIFIER_CIRCLES}
      paths={MAGNIFIER_PATHS}
      ariaHidden
    />
  );
  return (
    <Input
      type="search"
      icon={icon ?? defaultIcon}
      placeholder={placeholder}
      clearable={clearable}
      {...rest}
    />
  );
}

export const HausSearchField = SearchField;

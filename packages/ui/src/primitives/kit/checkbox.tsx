/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import * as React from 'react';
import {
  colorToken,
  corners,
  insets,
  px,
  transparentColor,
  type ColorValue,
} from '../../ir/geometry.js';
import { SolidMaterial } from '../../ir/materials.js';
import type { UiStyleSpec } from '../../ir/node.js';
import { resolveColorToCss } from '../../renderers/contract.js';
import { resolveCapsuleThumbColor } from '../../styles/controls.js';
import { composeStyles } from '../../styles/sheet.js';
import { useHausUi } from '../context.js';
import { Box, Pressable, Row, Text, VectorGraphic } from '../elements.js';
import { useControllable } from './controllable.js';

export interface CheckboxProps {
  readonly id?: string;
  readonly checked?: boolean;
  readonly defaultChecked?: boolean;
  readonly indeterminate?: boolean;
  readonly disabled?: boolean;
  readonly accentColor?: ColorValue;
  readonly label?: React.ReactNode;
  readonly 'aria-label'?: string;
  readonly className?: string;
  readonly style?: UiStyleSpec;
  readonly onChange?: (checked: boolean) => void;
  readonly onCheckedChange?: (checked: boolean) => void;
}

const CHECK_PATH = [{ d: 'm3.5 8.5 3 3 6-7' }] as const;
const INDETERMINATE_PATH = [{ d: 'M4 8h8' }] as const;

export function Checkbox({
  id,
  checked: controlled,
  defaultChecked = false,
  indeterminate = false,
  disabled = false,
  accentColor,
  label,
  'aria-label': ariaLabel,
  className,
  style,
  onChange,
  onCheckedChange,
}: CheckboxProps): React.ReactElement {
  const { theme } = useHausUi();
  const emit = React.useCallback(
    (next: boolean) => {
      onChange?.(next);
      onCheckedChange?.(next);
    },
    [onChange, onCheckedChange],
  );
  const [checked, setChecked] = useControllable(controlled, defaultChecked, emit);
  const active = checked || indeterminate;
  const activeFill = accentColor ?? colorToken('controlAccent');
  const glyphColor = resolveCapsuleThumbColor(accentColor, theme);
  const glyphStroke = resolveColorToCss(glyphColor, theme, false);

  const box = (
    <Pressable
      id={id}
      role="checkbox"
      ariaChecked={active}
      ariaLabel={ariaLabel ?? (typeof label === 'string' ? label : undefined)}
      disabled={disabled}
      className={label ? undefined : className}
      dataKind="checkbox"
      onActivate={() => {
        if (!disabled) setChecked(!checked);
      }}
      style={composeStyles(
        {
          layout: {
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: px(16),
            height: px(16),
            padding: insets(0),
            flexShrink: 0,
          },
          material: new SolidMaterial(active ? activeFill : colorToken('glassWithin')),
          corners: corners(5, 'superellipse', 1.4),
          border: {
            width: active ? 0 : 1,
            style: active ? 'none' : 'solid',
            color: active ? transparentColor : colorToken('border'),
          },
          typography: { color: glyphColor },
          opacity: disabled ? 0.38 : 1,
          cursor: disabled ? 'default' : 'pointer',
          selectNone: true,
          transitionMs: 130,
          states: disabled
            ? undefined
            : {
                focus: { border: { width: 2, style: 'solid', color: colorToken('focusRing') } },
                pressed: { transform: { scale: 0.92 } },
              },
        },
        style,
      )}
    >
      {active && (
        <VectorGraphic
          viewWidth={16}
          viewHeight={16}
          width={12}
          height={12}
          stroke={glyphStroke}
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
          paths={indeterminate ? INDETERMINATE_PATH : CHECK_PATH}
          style={{ typography: { color: glyphColor } }}
          ariaHidden
        />
      )}
    </Pressable>
  );

  if (!label) return box;

  return (
    <Row
      className={className}
      gapPx={8}
      align="center"
      style={{ opacity: disabled ? 0.45 : 1, selectNone: true }}
    >
      {box}
      <Text size={13.5} weight={500}>
        {label}
      </Text>
    </Row>
  );
}

export const HausCheckbox = Checkbox;

export interface RadioGroupItem<T extends string = string> {
  readonly value: T;
  readonly label: React.ReactNode;
  readonly disabled?: boolean;
}

export interface RadioGroupProps<T extends string = string> {
  readonly id?: string;
  readonly items: readonly RadioGroupItem<T>[];
  readonly value?: T | null;
  readonly defaultValue?: T | null;
  readonly disabled?: boolean;
  readonly accentColor?: ColorValue;
  readonly orientation?: 'vertical' | 'horizontal';
  readonly 'aria-label'?: string;
  readonly className?: string;
  readonly style?: UiStyleSpec;
  readonly onChange?: (value: T) => void;
  readonly onValueChange?: (value: T) => void;
}

export function RadioGroup<T extends string = string>({
  id,
  items,
  value: controlled,
  defaultValue = null,
  disabled = false,
  accentColor,
  orientation = 'vertical',
  'aria-label': ariaLabel,
  className,
  style,
  onChange,
  onValueChange,
}: RadioGroupProps<T>): React.ReactElement {
  const { theme } = useHausUi();
  const activeFill = accentColor ?? colorToken('controlAccent');
  const dotColor = resolveCapsuleThumbColor(accentColor, theme);
  const emit = React.useCallback(
    (next: T) => {
      onChange?.(next);
      onValueChange?.(next);
    },
    [onChange, onValueChange],
  );
  const [value, setValue] = useControllable<T | null, T>(controlled, defaultValue, emit);

  const selectAt = (index: number) => {
    const item = items[index];
    if (!item || disabled || item.disabled) return;
    setValue(item.value);
  };

  return (
    <Box
      id={id}
      role="radiogroup"
      ariaLabel={ariaLabel}
      className={className}
      dataKind="radio-group"
      style={composeStyles(
        {
          layout: {
            display: 'flex',
            direction: orientation === 'horizontal' ? 'row' : 'column',
            alignItems: orientation === 'horizontal' ? 'center' : 'start',
            gap: px(orientation === 'horizontal' ? 16 : 8),
          },
        },
        style,
      )}
    >
      {items.map((item, idx) => {
        const selected = item.value === value;
        const itemDisabled = disabled || Boolean(item.disabled);
        return (
          <Pressable
            key={item.value}
            id={id ? `${id}-${item.value}` : undefined}
            role="radio"
            ariaChecked={selected}
            disabled={itemDisabled}
            dataKind="radio"
            onActivate={() => selectAt(idx)}
            onKeyDown={(ev) => {
              if (!['ArrowDown', 'ArrowRight', 'ArrowUp', 'ArrowLeft'].includes(ev.key)) return;
              ev.preventDefault();
              const dir = ev.key === 'ArrowDown' || ev.key === 'ArrowRight' ? 1 : -1;
              for (let step = 1; step <= items.length; step++) {
                const cand = (idx + dir * step + items.length) % items.length;
                if (!items[cand]?.disabled) {
                  selectAt(cand);
                  break;
                }
              }
            }}
            style={{
              layout: {
                display: 'inline-flex',
                direction: 'row',
                alignItems: 'center',
                gap: px(8),
                padding: insets(2, 0),
              },
              material: new SolidMaterial(transparentColor),
              border: { width: 0, style: 'none', color: transparentColor },
              opacity: itemDisabled ? 0.38 : 1,
              cursor: itemDisabled ? 'default' : 'pointer',
              selectNone: true,
            }}
          >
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
                material: new SolidMaterial(selected ? activeFill : colorToken('glassWithin')),
                corners: corners(999, 'round'),
                border: {
                  width: selected ? 0 : 1,
                  style: selected ? 'none' : 'solid',
                  color: selected ? transparentColor : colorToken('border'),
                },
              }}
            >
              {selected && (
                <Box
                  ariaHidden
                  style={{
                    layout: { width: px(6), height: px(6) },
                    material: new SolidMaterial(dotColor),
                    corners: corners(999, 'round'),
                  }}
                />
              )}
            </Box>
            <Text size={13.5} weight={500}>
              {item.label}
            </Text>
          </Pressable>
        );
      })}
    </Box>
  );
}

export const HausRadioGroup = RadioGroup;

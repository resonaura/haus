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
import { composeStyles } from '../../styles/sheet.js';
import { createGlassSurfaceMaterial, type ControlSize } from '../../tokens/controls.js';
import { useHausUi } from '../context.js';
import { Box, Pressable, Text, VectorGraphic } from '../elements.js';
import { HausPopover } from '../feedback.js';
import { useControllable } from './controllable.js';
import { Input } from './input.js';
import { createSpring } from './spring.js';

export interface ComboboxItem<T extends string = string> {
  readonly value: T;
  readonly label?: string;
  readonly disabled?: boolean;
}

export interface ComboboxProps<T extends string = string> {
  readonly id?: string;
  readonly items: readonly ComboboxItem<T>[];
  readonly value?: T | null;
  readonly defaultValue?: T | null;
  readonly inputValue?: string;
  readonly placeholder?: string;
  readonly icon?: React.ReactNode;
  readonly empty?: React.ReactNode;
  readonly disabled?: boolean;
  readonly size?: ControlSize;
  readonly 'aria-label'?: string;
  readonly className?: string;
  readonly style?: UiStyleSpec;
  readonly filter?: (item: ComboboxItem<T>, query: string) => boolean;
  readonly onChange?: (value: T | null) => void;
  readonly onValueChange?: (value: T | null) => void;
  readonly onInputValueChange?: (text: string) => void;
}

const CHEVRON_DOWN = [{ d: 'M4.5 6.5 8 10l3.5-3.5' }] as const;
const CHECK_MARK = [{ d: 'm3.5 8.5 3 3 6-7' }] as const;
const itemLabel = <T extends string>(item: ComboboxItem<T>): string => item.label ?? item.value;
const defaultFilter = <T extends string>(item: ComboboxItem<T>, query: string): boolean =>
  itemLabel(item).toLowerCase().includes(query.trim().toLowerCase());

export function Combobox<T extends string = string>({
  id,
  items,
  value: controlled,
  defaultValue = null,
  inputValue,
  placeholder,
  icon,
  empty = 'No results',
  disabled = false,
  size,
  'aria-label': ariaLabel,
  className,
  style,
  filter = defaultFilter,
  onChange,
  onValueChange,
  onInputValueChange,
}: ComboboxProps<T>): React.ReactElement {
  const ctx = useHausUi();
  const autoId = React.useId();
  const baseId = id ?? autoId;
  const emit = React.useCallback(
    (next: T | null) => {
      onChange?.(next);
      onValueChange?.(next);
    },
    [onChange, onValueChange],
  );
  const [value, setValue] = useControllable<T | null>(controlled, defaultValue, emit);
  const chosen = items.find((it) => it.value === value);
  const [text, setText] = useControllable(
    inputValue,
    chosen ? itemLabel(chosen) : '',
    onInputValueChange,
  );

  const [open, setOpen] = React.useState(false);
  const [typed, setTyped] = React.useState(false);
  const [activeVal, setActiveVal] = React.useState<T | null>(null);
  const [openProgress, setOpenProgress] = React.useState(0);

  const reducedRef = React.useRef(ctx.viewport.reducedMotion);
  reducedRef.current = ctx.viewport.reducedMotion;

  React.useEffect(() => {
    if (!open && chosen && text !== itemLabel(chosen)) {
      setText(itemLabel(chosen));
    }
  }, [chosen, open, setText, text]);

  React.useEffect(() => {
    if (!open) {
      setOpenProgress(0);
      return undefined;
    }
    const spring = createSpring(
      0,
      1296,
      72,
      (v) => setOpenProgress(Number(Math.max(0, Math.min(1, v)).toFixed(3))),
      () => reducedRef.current,
    );
    spring.set(1, false, 8);
    return () => spring.stop();
  }, [open]);

  const listed = typed && text.trim() ? items.filter((it) => filter(it, text)) : items;
  const reachable = listed.filter((it) => !it.disabled);
  const activeItem = open ? reachable.find((it) => it.value === activeVal) : undefined;

  const chooseItem = (item: ComboboxItem<T>) => {
    if (item.disabled) return;
    setValue(item.value);
    setText(itemLabel(item));
    setTyped(false);
    setOpen(false);
  };

  const closeMenu = () => {
    setOpen(false);
    setTyped(false);
    if (text.trim() === '') {
      if (value !== null) setValue(null);
      setText('');
    } else if (chosen) {
      setText(itemLabel(chosen));
    }
  };

  const trigger = (
    <Box
      style={composeStyles(
        { layout: { position: 'relative', width: pct(100), maxWidth: px(360) } },
        style,
      )}
    >
      <Input
        id={baseId}
        role="combobox"
        aria-label={ariaLabel}
        aria-expanded={open}
        aria-controls={open ? `${baseId}-listbox` : undefined}
        aria-autocomplete="list"
        aria-activedescendant={activeItem ? `${baseId}-opt-${activeItem.value}` : undefined}
        value={text}
        placeholder={placeholder}
        icon={icon}
        disabled={disabled}
        size={size}
        clearable={false}
        className={className}
        trailing={
          <Pressable
            tabIndex={-1}
            ariaLabel="Show options"
            ariaExpanded={open}
            disabled={disabled}
            onActivate={() => {
              if (open) closeMenu();
              else {
                setTyped(false);
                setActiveVal(chosen && !chosen.disabled ? chosen.value : null);
                setOpen(true);
              }
            }}
            style={{
              layout: {
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: px(24),
                height: px(24),
                margin: insets(0, -6, 0, 0),
                padding: insets(0),
              },
              material: new SolidMaterial(transparentColor),
              border: { width: 0, style: 'none', color: transparentColor },
              typography: { color: colorToken('placeholder') },
              cursor: disabled ? 'default' : 'pointer',
            }}
          >
            <VectorGraphic
              viewWidth={16}
              viewHeight={16}
              width={15}
              height={15}
              stroke="currentColor"
              strokeWidth={1.75}
              strokeLinecap="round"
              strokeLinejoin="round"
              paths={CHEVRON_DOWN}
              ariaHidden
            />
          </Pressable>
        }
        onValueChange={(next) => {
          setText(next);
          setTyped(true);
          const matches = next.trim() ? items.filter((it) => filter(it, next)) : items;
          setActiveVal(next.trim() ? (matches.find((it) => !it.disabled)?.value ?? null) : null);
          setOpen(true);
        }}
        onFocus={() => {
          if (!open && !disabled) {
            setTyped(false);
            setActiveVal(chosen && !chosen.disabled ? chosen.value : null);
            setOpen(true);
          }
        }}
        onKeyDown={(ev) => {
          if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
            ev.preventDefault();
            const down = ev.key === 'ArrowDown';
            if (!open) {
              setTyped(false);
              const all = items.filter((it) => !it.disabled);
              setActiveVal(
                chosen && !chosen.disabled
                  ? chosen.value
                  : ((down ? all[0] : all[all.length - 1])?.value ?? null),
              );
              setOpen(true);
              return;
            }
            if (reachable.length === 0) return;
            const cur = reachable.findIndex((it) => it.value === activeVal);
            const next =
              cur < 0
                ? down
                  ? 0
                  : reachable.length - 1
                : (cur + (down ? 1 : -1) + reachable.length) % reachable.length;
            setActiveVal(reachable[next]?.value ?? null);
          } else if (ev.key === 'Enter' && activeItem) {
            ev.preventDefault();
            chooseItem(activeItem);
          } else if (ev.key === 'Escape' && open) {
            ev.preventDefault();
            ev.stopPropagation();
            closeMenu();
          }
        }}
      />
    </Box>
  );

  return (
    <HausPopover
      open={open}
      placement="bottom"
      align="start"
      onOpenChange={(next) => {
        if (!next) closeMenu();
        else setOpen(true);
      }}
      trigger={trigger}
      style={{
        layout: { minWidth: px(220), maxHeight: px(280), padding: insets(6), overflow: 'auto' },
        material: createGlassSurfaceMaterial(ctx.theme, {
          variant: 'menu',
          rimPreset: 'panel',
          reducedTransparency: ctx.viewport.reducedTransparency,
        }),
        corners: corners(20, 'superellipse', 1.4),
        border: { width: 0.5, style: 'solid', color: colorToken('materialEdge') },
        shadows: [{ offsetX: 0, offsetY: 12, blurRadius: 40, color: colorToken('shadow') }],
        opacity: openProgress,
        transform: { scale: Number((0.88 + 0.12 * openProgress).toFixed(3)) },
      }}
    >
      <Box id={`${baseId}-listbox`} role="listbox" ariaLabel={ariaLabel}>
        {listed.map((item) => {
          const isChosen = item.value === value;
          const isHighlighted = activeItem?.value === item.value;
          return (
            <Pressable
              key={item.value}
              id={`${baseId}-opt-${item.value}`}
              role="option"
              ariaSelected={isChosen}
              disabled={item.disabled}
              onPointerEnter={() => {
                if (!item.disabled) setActiveVal(item.value);
              }}
              onActivate={() => chooseItem(item)}
              style={{
                layout: {
                  display: 'flex',
                  direction: 'row',
                  alignItems: 'center',
                  justifyContent: 'between',
                  gap: px(10),
                  width: pct(100),
                  minHeight: px(32),
                  padding: insets(6, 12),
                },
                material: new SolidMaterial(
                  isHighlighted ? colorToken('selectionHighlight') : transparentColor,
                ),
                corners: corners(14, 'superellipse', 1.4),
                border: { width: 0, style: 'none', color: transparentColor },
                opacity: item.disabled ? 0.38 : 1,
                cursor: item.disabled ? 'default' : 'pointer',
              }}
            >
              <Text size={13.5} weight={isChosen ? 600 : 500}>
                {itemLabel(item)}
              </Text>
              {isChosen && (
                <VectorGraphic
                  viewWidth={16}
                  viewHeight={16}
                  width={15}
                  height={15}
                  stroke="currentColor"
                  strokeWidth={1.75}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  paths={CHECK_MARK}
                  ariaHidden
                />
              )}
            </Pressable>
          );
        })}
        {listed.length === 0 && (
          <Box style={{ layout: { padding: insets(10, 12) } }}>
            <Text size={13} tone="muted">
              {empty}
            </Text>
          </Box>
        )}
      </Box>
    </HausPopover>
  );
}

export const HausCombobox = Combobox;

/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import * as React from 'react';
import { colorToken, insets, pct, px, transparentColor } from '../../ir/geometry.js';
import { SolidMaterial } from '../../ir/materials.js';
import type { UiStyleSpec } from '../../ir/node.js';
import { keepElementVisibleInScroll } from '../../renderers/scroll-handle.js';
import { composeStyles } from '../../styles/sheet.js';
import type { ControlSize } from '../../tokens/controls.js';
import { useHausUi } from '../context.js';
import { Box, Pressable, Text, VectorGraphic } from '../elements.js';
import { nowMs, useControllable } from './controllable.js';
import { Input } from './input.js';
import { PickerOptionRow, PickerPopover, usePopoverSpringPresence } from './picker/menu.js';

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
  readonly open?: boolean;
  readonly defaultOpen?: boolean;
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
  readonly onOpenChange?: (open: boolean) => void;
  readonly onInputValueChange?: (text: string) => void;
}

const CHEVRON_DOWN = [{ d: 'M4.5 6.5 8 10l3.5-3.5' }] as const;
const itemLabel = <T extends string>(item: ComboboxItem<T>): string => item.label ?? item.value;
const defaultFilter = <T extends string>(item: ComboboxItem<T>, query: string): boolean =>
  itemLabel(item).toLowerCase().includes(query.trim().toLowerCase());

export function Combobox<T extends string = string>({
  id,
  items,
  value: controlled,
  defaultValue = null,
  open: controlledOpen,
  defaultOpen = false,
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
  onOpenChange,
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

  const [openState, setOpenState] = useControllable(controlledOpen, defaultOpen, onOpenChange);
  const open = openState && !disabled;
  const [width, setWidth] = React.useState(220);
  const [typed, setTyped] = React.useState(false);
  const [activeVal, setActiveVal] = React.useState<T | null>(null);
  const { shown, progress } = usePopoverSpringPresence(open, ctx.viewport.reducedMotion);
  const scrollRef = React.useRef<unknown>(null);
  const optionRefs = React.useRef(new Map<T, unknown>());
  const lastTriggerCloseAtRef = React.useRef(-Infinity);

  React.useEffect(() => {
    if (!open && chosen && text !== itemLabel(chosen)) {
      setText(itemLabel(chosen));
    }
  }, [chosen, open, setText, text]);

  React.useEffect(() => {
    if (disabled && openState) setOpenState(false);
  }, [disabled, openState, setOpenState]);

  const listed = typed && text.trim() ? items.filter((it) => filter(it, text)) : items;
  const lastListedRef = React.useRef(listed);
  if (open) lastListedRef.current = listed;
  const visibleItems = open ? listed : lastListedRef.current;

  const reachable = listed.filter((it) => !it.disabled);
  const activeItem = open ? reachable.find((it) => it.value === activeVal) : undefined;

  React.useEffect(() => {
    if (!open || activeVal === null) return;
    keepElementVisibleInScroll(scrollRef.current, optionRefs.current.get(activeVal), {
      axis: 'y',
      align: 'nearest',
      reducedMotion: ctx.viewport.reducedMotion,
    });
  }, [open, activeVal, ctx.viewport.reducedMotion]);

  const chooseItem = (item: ComboboxItem<T>) => {
    if (item.disabled) return;
    setValue(item.value);
    setText(itemLabel(item));
    setTyped(false);
    setOpenState(false);
  };

  const closeMenu = () => {
    setOpenState(false);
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
      onLayout={(bounds) => setWidth(Math.max(220, bounds.width))}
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
              if (open) {
                lastTriggerCloseAtRef.current = nowMs();
                closeMenu();
              } else if (!shown && nowMs() - lastTriggerCloseAtRef.current >= 320) {
                setTyped(false);
                setActiveVal(chosen && !chosen.disabled ? chosen.value : null);
                setOpenState(true);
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
          setOpenState(true);
        }}
        onFocus={() => {
          if (!open && !disabled) {
            setTyped(false);
            setActiveVal(chosen && !chosen.disabled ? chosen.value : null);
            setOpenState(true);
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
              setOpenState(true);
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
    <PickerPopover
      baseId={baseId}
      open={open}
      shown={shown}
      progress={progress}
      minWidth={width}
      ariaLabel={ariaLabel}
      trigger={trigger}
      scrollRef={scrollRef}
      onOpenChange={(next) => {
        if (!next) closeMenu();
        else setOpenState(true);
      }}
    >
      {visibleItems.map((item) => (
        <PickerOptionRow
          key={item.value}
          id={`${baseId}-opt-${item.value}`}
          label={itemLabel(item)}
          selected={item.value === value}
          highlighted={activeItem?.value === item.value}
          disabled={item.disabled}
          pressableRef={(node) => {
            if (node) optionRefs.current.set(item.value, node);
            else optionRefs.current.delete(item.value);
          }}
          onPointerEnter={() => {
            if (!item.disabled) setActiveVal(item.value);
          }}
          onActivate={() => chooseItem(item)}
        />
      ))}
      {visibleItems.length === 0 && (
        <Box style={{ layout: { padding: insets(10, 12) } }}>
          <Text size={13} tone="muted">
            {empty}
          </Text>
        </Box>
      )}
    </PickerPopover>
  );
}

export const HausCombobox = Combobox;

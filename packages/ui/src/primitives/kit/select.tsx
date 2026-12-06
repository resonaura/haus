/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import * as React from 'react';
import { colorToken, corners, insets, pct, px } from '../../ir/geometry.js';
import type { UiStyleSpec } from '../../ir/node.js';
import { keepElementVisibleInScroll } from '../../renderers/scroll-handle.js';
import { composeStyles } from '../../styles/sheet.js';
import {
  CONTROL_SIZES,
  createGlassSurfaceMaterial,
  type ControlSize,
} from '../../tokens/controls.js';
import { useHausUi } from '../context.js';
import { Box, Pressable, Text, VectorGraphic } from '../elements.js';
import { GlassWithinContext, nowMs, useControlSize, useControllable } from './controllable.js';
import { PickerOptionRow, PickerPopover, usePopoverSpringPresence } from './picker/menu.js';
import { SelectFormInput } from './picker/form.js';

export interface SelectFieldItem<T extends string = string> {
  readonly value: T;
  readonly label: string;
  readonly disabled?: boolean;
}
export interface SelectFieldProps<T extends string = string> {
  readonly id?: string;
  readonly name?: string;
  readonly items: readonly SelectFieldItem<T>[];
  readonly value?: T;
  readonly defaultValue?: T;
  readonly multiple?: boolean;
  readonly values?: readonly T[];
  readonly defaultValues?: readonly T[];
  readonly open?: boolean;
  readonly defaultOpen?: boolean;
  readonly placeholder?: string;
  readonly disabled?: boolean;
  readonly required?: boolean;
  readonly size?: ControlSize;
  readonly 'aria-label'?: string;
  readonly 'aria-invalid'?: boolean;
  readonly className?: string;
  readonly style?: UiStyleSpec;
  readonly onChange?: (value: T) => void;
  readonly onValueChange?: (value: T) => void;
  readonly onMultiChange?: (values: T[]) => void;
  readonly onOpenChange?: (open: boolean) => void;
}
const CHEVRONS = [{ d: 'm5 6 3-3 3 3M5 10l3 3 3-3' }] as const;

/** Shared non-editable picker using the same field and menu optics as Combobox. */
export function Select<T extends string = string>({
  id,
  name,
  items,
  value: controlled,
  defaultValue,
  multiple = false,
  values: controlledValues,
  defaultValues,
  open: controlledOpen,
  defaultOpen = false,
  placeholder = 'Select…',
  disabled = false,
  required,
  size: explicitSize,
  'aria-label': ariaLabel,
  'aria-invalid': ariaInvalid,
  className,
  style,
  onChange,
  onValueChange,
  onMultiChange,
  onOpenChange,
}: SelectFieldProps<T>) {
  const ctx = useHausUi();
  const within = React.useContext(GlassWithinContext);
  const size = useControlSize(explicitSize, 'lg');
  const dim = CONTROL_SIZES[size];
  const autoId = React.useId();
  const baseId = id ?? autoId;
  const fallback = defaultValue ?? items.find((item) => !item.disabled)?.value;
  const [value, setValue] = useControllable(controlled, fallback, (next) => {
    if (next !== undefined) {
      onChange?.(next);
      onValueChange?.(next);
    }
  });
  const [width, setWidth] = React.useState(220);
  const [values, setValues] = useControllable<readonly T[], T[]>(
    controlledValues,
    defaultValues ?? [],
    onMultiChange,
  );
  const [openState, setOpenState] = useControllable(controlledOpen, defaultOpen, onOpenChange);
  const open = openState && !disabled;
  const [active, setActive] = React.useState<T | undefined>();
  const { shown, progress } = usePopoverSpringPresence(open, ctx.viewport.reducedMotion);
  const triggerRef = React.useRef<unknown>(null);
  const scrollRef = React.useRef<unknown>(null);
  const optionRefs = React.useRef(new Map<T, unknown>());
  const query = React.useRef({ text: '', at: 0 });
  const lastTriggerCloseAtRef = React.useRef(-Infinity);
  const selected = (item: SelectFieldItem<T>) =>
    multiple ? values.includes(item.value) : item.value === value;
  const chosen = items.find(selected);
  const reachable = items.filter((item) => !item.disabled);
  const focusTrigger = () => {
    if (
      triggerRef.current &&
      typeof triggerRef.current === 'object' &&
      'focus' in triggerRef.current &&
      typeof triggerRef.current.focus === 'function'
    )
      triggerRef.current.focus();
  };
  const close = (restore = false) => {
    setOpenState(false);
    if (restore) focusTrigger();
  };
  const show = (last = false) => {
    if (disabled || !reachable.length) return;
    setActive(
      chosen && !chosen.disabled ? chosen.value : (last ? reachable.at(-1) : reachable[0])?.value,
    );
    setOpenState(true);
  };
  const choose = (item: SelectFieldItem<T>) => {
    if (disabled || item.disabled) return;
    if (multiple) {
      setValues(
        selected(item) ? values.filter((value) => value !== item.value) : [...values, item.value],
      );
      setActive(item.value);
      focusTrigger();
    } else {
      setValue(item.value);
      close(true);
    }
  };
  React.useEffect(() => {
    if (disabled && openState) setOpenState(false);
  }, [disabled, openState, setOpenState]);
  React.useEffect(() => {
    if (open && !reachable.some((item) => item.value === active)) {
      setActive((chosen && !chosen.disabled ? chosen.value : reachable[0]?.value) ?? undefined);
    }
  }, [active, chosen, items, open, reachable]);
  React.useEffect(() => {
    if (!open || active === undefined) return;
    keepElementVisibleInScroll(scrollRef.current, optionRefs.current.get(active), {
      axis: 'y',
      align: 'nearest',
      reducedMotion: ctx.viewport.reducedMotion,
    });
  }, [open, active, ctx.viewport.reducedMotion]);
  const displayLabel =
    (multiple
      ? items
          .filter(selected)
          .map((item) => item.label)
          .join(', ')
      : chosen?.label) || placeholder;
  const trigger = (
    <Box
      className={className}
      dataKind="select-field"
      onLayout={(bounds) => setWidth(Math.max(220, bounds.width))}
      style={{
        layout: {
          position: 'relative',
          display: 'inline-flex',
          direction: 'column',
          width: style?.layout?.width,
          minWidth: style?.layout?.minWidth ?? px(0),
          maxWidth: style?.layout?.maxWidth ?? pct(100),
          flexGrow: style?.layout?.flexGrow,
          flexShrink: style?.layout?.flexShrink ?? 1,
          alignSelf: style?.layout?.alignSelf ?? 'stretch',
        },
      }}
    >
      <Pressable
        id={baseId}
        role="combobox"
        title={displayLabel}
        ariaLabel={ariaLabel}
        ariaHasPopup="listbox"
        ariaExpanded={open}
        ariaControls={open ? `${baseId}-listbox` : undefined}
        ariaActiveDescendant={
          open && active !== undefined ? `${baseId}-opt-${encodeURIComponent(active)}` : undefined
        }
        ariaRequired={required}
        ariaInvalid={ariaInvalid}
        disabled={disabled}
        pressableRef={triggerRef}
        onActivate={() => {
          if (open) {
            lastTriggerCloseAtRef.current = nowMs();
            close();
          } else if (!shown && nowMs() - lastTriggerCloseAtRef.current >= 320) {
            show();
          }
        }}
        onKeyDown={(event) => {
          if (disabled) return;
          if (event.key === 'Escape' && open) {
            event.preventDefault();
            event.stopPropagation();
            close(true);
            return;
          }
          if (event.key === 'Tab') {
            close();
            return;
          }
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            if (!open) {
              show(event.key === 'ArrowUp');
              return;
            }
            const index = reachable.findIndex((item) => item.value === active);
            setActive(
              reachable[
                (index + (event.key === 'ArrowDown' ? 1 : -1) + reachable.length) % reachable.length
              ]?.value,
            );
            return;
          }
          if (event.key === 'Home' || event.key === 'End') {
            event.preventDefault();
            if (!open) show();
            setActive((event.key === 'Home' ? reachable[0] : reachable.at(-1))?.value);
            return;
          }
          if ((event.key === 'Enter' || event.key === ' ') && open) {
            event.preventDefault();
            const item = reachable.find((item) => item.value === active);
            if (item) choose(item);
            return;
          }
          if (event.key.length === 1 && event.key !== ' ') {
            event.preventDefault();
            const now = Date.now();
            query.current = {
              text:
                (now - query.current.at < 700 ? query.current.text : '') +
                event.key.toLocaleLowerCase(),
              at: now,
            };
            const found = reachable.find((item) =>
              item.label.toLocaleLowerCase().startsWith(query.current.text),
            );
            if (found) {
              setActive(found.value);
              if (!open && !multiple) setValue(found.value);
              else if (!open) {
                show();
                setActive(found.value);
              }
            }
          }
        }}
        style={composeStyles(
          {
            layout: {
              position: 'relative',
              display: 'inline-flex',
              direction: 'row',
              alignSelf: 'stretch',
              alignItems: 'center',
              justifyContent: 'between',
              gap: px(12),
              minWidth: px(100),
              maxWidth: pct(100),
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
            border: { width: 0.5, style: 'solid', color: colorToken('materialEdge') },
            glassRim: { preset: 'pill', radiusPx: dim.height / 2, opacity: 0.55 },
            typography: { color: colorToken('textPrimary') },
            opacity: disabled ? 0.38 : 1,
            states: {
              focus: { border: { width: 2, style: 'solid', color: colorToken('focusRing') } },
            },
          },
          style,
        )}
      >
        <Text
          size={dim.fontSize}
          weight={500}
          style={{
            layout: {
              display: 'block',
              flexGrow: 1,
              flexShrink: 1,
              minWidth: px(0),
              overflow: 'hidden',
            },
            typography: {
              align: 'left',
              maxLines: 1,
              truncate: true,
              whiteSpace: 'nowrap',
            },
            pointerEvents: 'none',
          }}
        >
          {displayLabel}
        </Text>
        <Box
          ariaHidden
          style={{
            layout: { flexShrink: 0 },
            typography: { color: colorToken('textMuted') },
            pointerEvents: 'none',
          }}
        >
          <VectorGraphic
            viewWidth={16}
            viewHeight={16}
            width={14}
            height={16}
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
            paths={CHEVRONS}
            ariaHidden
          />
        </Box>
      </Pressable>
      <SelectFormInput
        id={`${baseId}-form`}
        name={name}
        tabIndex={-1}
        ariaHidden
        value={value ?? ''}
        multiple={multiple}
        values={values}
        options={chosen ? items : [{ value: '', label: placeholder, disabled: true }, ...items]}
        disabled={disabled}
        required={required}
        ariaLabel={ariaLabel}
        ariaInvalid={ariaInvalid}
        onReset={() => {
          if (multiple) setValues([...(defaultValues ?? [])]);
          else setValue(fallback);
          close();
        }}
        onMultiChange={(next) => {
          if (disabled) return;
          const allowed = new Set(next);
          setValues(
            items
              .filter((item) =>
                item.disabled ? values.includes(item.value) : allowed.has(item.value),
              )
              .map((item) => item.value),
          );
        }}
        onChange={(next) => {
          if (disabled) return;
          const item = items.find((item) => item.value === next);
          if (item && !item.disabled) setValue(item.value);
        }}
        style={{
          layout: { position: 'absolute', inset: insets(0), width: pct(100), height: pct(100) },
          opacity: 0,
          pointerEvents: 'none',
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
      multiple={multiple}
      anchorStyle={{
        layout: {
          direction: 'column',
          width: style?.layout?.width,
          minWidth: style?.layout?.minWidth ?? px(0),
          maxWidth: style?.layout?.maxWidth ?? pct(100),
          flexGrow: style?.layout?.flexGrow,
          flexShrink: style?.layout?.flexShrink ?? 1,
          alignSelf: style?.layout?.alignSelf,
        },
      }}
      trigger={trigger}
      scrollRef={scrollRef}
      onOpenChange={(next) => (next ? show() : close())}
    >
      {items.map((item) => (
        <PickerOptionRow
          key={item.value}
          id={`${baseId}-opt-${encodeURIComponent(item.value)}`}
          label={item.label}
          selected={selected(item)}
          highlighted={item.value === active}
          disabled={item.disabled}
          tabIndex={-1}
          pressableRef={(node) => {
            if (node) optionRefs.current.set(item.value, node);
            else optionRefs.current.delete(item.value);
          }}
          onPointerEnter={() => {
            if (!item.disabled) setActive(item.value);
          }}
          onActivate={() => choose(item)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              close(true);
            }
          }}
        />
      ))}
      {!items.length && (
        <Box paddingPx={10}>
          <Text size={13} tone="muted">
            No options
          </Text>
        </Box>
      )}
    </PickerPopover>
  );
}

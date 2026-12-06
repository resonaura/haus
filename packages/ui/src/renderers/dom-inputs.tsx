/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import * as React from 'react';
import type { RenderContext } from './contract.js';
import type {
  HostCheckboxProps,
  HostFileInputProps,
  HostRangeInputProps,
  HostSelectProps,
  HostTextAreaProps,
  HostTextInputProps,
} from './host.js';
import { mergeSurfaceStyle } from './dom-helpers.js';
import { compileStyleToReactCss } from './react-dom.js';

export function DomTextInput({
  props,
  context,
}: {
  readonly props: HostTextInputProps;
  readonly context: RenderContext;
}): React.ReactElement {
  const autoListId = React.useId();
  const listId = props.suggestions?.length ? `haus-dl-${autoListId}` : undefined;
  const { style } = compileStyleToReactCss(props.style ?? {}, context);
  const mergedStyle = mergeSurfaceStyle(
    { outline: 'none', boxSizing: 'border-box', ...style },
    props.surfaceTokens,
  );
  const input = (
    <input
      ref={props.inputRef as React.Ref<HTMLInputElement> | undefined}
      id={props.id}
      name={props.name}
      type={props.inputType ?? 'text'}
      inputMode={props.inputMode}
      pattern={props.pattern}
      role={props.role}
      list={listId}
      className={props.className}
      value={props.value}
      placeholder={props.placeholder}
      min={props.min}
      max={props.max}
      step={props.step}
      maxLength={props.maxLength}
      autoComplete={props.autoComplete}
      autoCapitalize={props.autoCapitalize}
      spellCheck={props.spellCheck}
      disabled={props.disabled}
      readOnly={props.readOnly}
      required={props.required}
      autoFocus={props.autoFocus}
      aria-label={props.ariaLabel}
      aria-invalid={props.ariaInvalid}
      aria-autocomplete={props.ariaAutoComplete}
      aria-expanded={props.ariaExpanded}
      aria-controls={props.ariaControls}
      aria-activedescendant={props.ariaActiveDescendant}
      data-haus-kind="input"
      onChange={(event) => props.onChange?.(event.target.value)}
      onFocus={props.onFocus}
      onBlur={props.onBlur}
      onKeyDown={
        props.onKeyDown || props.onSubmit
          ? (event) => {
              props.onKeyDown?.({
                key: event.key,
                altKey: event.altKey,
                shiftKey: event.shiftKey,
                ctrlKey: event.ctrlKey,
                metaKey: event.metaKey,
                target: event.target,
                currentTarget: event.currentTarget,
                preventDefault: () => event.preventDefault(),
                stopPropagation: () => event.stopPropagation(),
              });
              if (
                event.key === 'Enter' &&
                !event.defaultPrevented &&
                !event.nativeEvent.isComposing &&
                props.onSubmit
              ) {
                event.preventDefault();
                props.onSubmit();
              }
            }
          : undefined
      }
      style={mergedStyle}
    />
  );
  if (!listId || !props.suggestions?.length) return input;
  return (
    <>
      {input}
      <datalist id={listId}>
        {props.suggestions.map((entry) =>
          typeof entry === 'string' ? (
            <option key={entry} value={entry} />
          ) : (
            <option key={entry.value} value={entry.value}>
              {entry.label}
            </option>
          ),
        )}
      </datalist>
    </>
  );
}

export function DomTextArea({
  props,
  context,
}: {
  readonly props: HostTextAreaProps;
  readonly context: RenderContext;
}): React.ReactElement {
  const internalRef = React.useRef<HTMLTextAreaElement | null>(null);
  React.useEffect(() => {
    internalRef.current?.setCustomValidity(props.customValidity ?? '');
  }, [props.customValidity]);
  const assignRef = (node: HTMLTextAreaElement | null) => {
    internalRef.current = node;
    const external = props.textAreaRef;
    if (typeof external === 'function') external(node);
    else if (external && typeof external === 'object' && 'current' in external) {
      (external as React.MutableRefObject<unknown>).current = node;
    }
  };
  const { style } = compileStyleToReactCss(props.style ?? {}, context);
  return (
    <textarea
      ref={assignRef}
      id={props.id}
      name={props.name}
      className={props.className}
      value={props.value}
      rows={props.rows ?? 4}
      placeholder={props.placeholder}
      disabled={props.disabled}
      readOnly={props.readOnly}
      required={props.required}
      spellCheck={props.spellCheck}
      aria-label={props.ariaLabel}
      data-haus-kind="textarea"
      onChange={(event) => props.onChange?.(event.target.value)}
      style={{ outline: 'none', boxSizing: 'border-box', ...style }}
    />
  );
}

export function DomSelect({
  props,
  context,
}: {
  readonly props: HostSelectProps;
  readonly context: RenderContext;
}): React.ReactElement {
  const selectRef = React.useRef<HTMLSelectElement>(null);
  const onReset = React.useRef(props.onReset);
  onReset.current = props.onReset;
  React.useEffect(() => {
    const form = selectRef.current?.form;
    if (!form) return;
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const reset = (event: Event) => {
      // A microtask can precede later reset listeners and the browser's default reset action.
      const timer = setTimeout(() => {
        timers.delete(timer);
        if (!event.defaultPrevented && selectRef.current?.isConnected) onReset.current?.();
      }, 0);
      timers.add(timer);
    };
    form.addEventListener('reset', reset);
    return () => {
      form.removeEventListener('reset', reset);
      for (const timer of timers) clearTimeout(timer);
    };
  }, []);
  const { style } = compileStyleToReactCss(props.style ?? {}, context);
  const mergedStyle = mergeSurfaceStyle(
    props.ariaHidden ? { ...style, zIndex: -1, pointerEvents: 'none' } : style,
    props.surfaceTokens,
  );
  return (
    <select
      ref={selectRef}
      id={props.id}
      name={props.name}
      className={props.className}
      tabIndex={props.tabIndex}
      aria-hidden={props.ariaHidden}
      multiple={props.multiple}
      value={props.multiple ? [...(props.values ?? [])] : props.value}
      disabled={props.disabled}
      required={props.required}
      aria-label={props.ariaLabel}
      aria-invalid={props.ariaInvalid}
      data-haus-kind="select"
      onChange={(event) => {
        if (props.multiple) {
          props.onMultiChange?.([...event.target.selectedOptions].map((opt) => opt.value));
        } else {
          props.onChange?.(event.target.value);
        }
      }}
      style={mergedStyle}
    >
      {props.options.map((opt) => (
        <option key={opt.value} value={opt.value} disabled={opt.disabled}>
          {opt.label}
        </option>
      ))}
    </select>
  );
}

export function DomCheckbox({
  props,
  context,
}: {
  readonly props: HostCheckboxProps;
  readonly context: RenderContext;
}): React.ReactElement {
  const ref = React.useRef<HTMLInputElement | null>(null);
  React.useEffect(() => {
    if (ref.current) ref.current.indeterminate = Boolean(props.indeterminate);
  }, [props.indeterminate]);
  const { style } = compileStyleToReactCss(props.style ?? {}, context);
  return (
    <input
      ref={ref}
      id={props.id}
      name={props.name}
      type="checkbox"
      className={props.className}
      checked={props.checked}
      disabled={props.disabled}
      aria-label={props.ariaLabel}
      data-haus-kind="checkbox"
      onClick={props.stopPropagation ? (event) => event.stopPropagation() : undefined}
      onChange={(event) => props.onChange?.(event.target.checked)}
      style={style}
    />
  );
}

export function DomFileInput({
  props,
  context,
}: {
  readonly props: HostFileInputProps;
  readonly context: RenderContext;
}): React.ReactElement {
  const { style } = compileStyleToReactCss(props.style ?? {}, context);
  return (
    <input
      id={props.id}
      type="file"
      className={props.className}
      accept={props.accept}
      disabled={props.disabled}
      aria-label={props.ariaLabel}
      data-haus-kind="file-input"
      onChange={(event) => props.onFileChange?.(event.currentTarget.files?.[0])}
      style={style}
    />
  );
}

export function DomRangeInput({
  props,
}: {
  readonly props: HostRangeInputProps;
}): React.ReactElement {
  const dragStartRef = React.useRef<number | null>(null);
  const activePointerRef = React.useRef<number | null>(null);
  const inactive = Boolean(props.disabled) || !(props.step > 0) || !(props.max > props.min);

  const snapValue = React.useCallback(
    (raw: number): number => {
      const snapped = props.min + Math.round((raw - props.min) / props.step) * props.step;
      const clamped = Math.max(props.min, Math.min(props.max, snapped));
      return Math.round(clamped * 1e6) / 1e6;
    },
    [props.max, props.min, props.step],
  );

  const valueAtClientX = React.useCallback(
    (el: HTMLInputElement, clientX: number): number | undefined => {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0) return undefined;
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      if (ratio <= 0) return props.min;
      if (ratio >= 1) return props.max;
      return snapValue(props.min + ratio * (props.max - props.min));
    },
    [props.max, props.min, snapValue],
  );

  const finishDrag = React.useCallback(
    (el: HTMLInputElement, commitValue?: number) => {
      if (dragStartRef.current === null) return;
      dragStartRef.current = null;
      const pointerId = activePointerRef.current;
      activePointerRef.current = null;
      if (pointerId !== null) {
        try {
          if (el.hasPointerCapture?.(pointerId)) el.releasePointerCapture(pointerId);
        } catch {
          // Ignore if already released by the browser.
        }
      }
      props.onPressEnd?.();
      if (commitValue !== undefined) {
        props.onChange?.(commitValue);
        props.onChangeEnd?.(commitValue);
      }
    },
    [props],
  );

  return (
    <input
      id={props.id}
      type="range"
      aria-label={props.ariaLabel}
      min={props.min}
      max={props.max}
      step={props.step}
      value={props.value}
      disabled={props.disabled}
      data-haus-kind="range-input"
      onPointerDown={(event) => {
        if (inactive || event.button !== 0) return;
        event.preventDefault();
        const input = event.currentTarget;
        input.focus();
        activePointerRef.current = event.pointerId;
        try {
          input.setPointerCapture?.(event.pointerId);
        } catch {
          // Ignore synthetic pointers that cannot capture.
        }
        dragStartRef.current = props.value;
        props.onPressStart?.();
        const next = valueAtClientX(input, event.clientX);
        if (next !== undefined) props.onChange?.(next);
      }}
      onPointerMove={(event) => {
        if (dragStartRef.current === null || event.pointerId !== activePointerRef.current) return;
        const next = valueAtClientX(event.currentTarget, event.clientX);
        if (next !== undefined) props.onChange?.(next);
      }}
      onPointerUp={(event) => {
        if (dragStartRef.current === null || event.pointerId !== activePointerRef.current) return;
        const next = valueAtClientX(event.currentTarget, event.clientX);
        finishDrag(event.currentTarget, next ?? props.value);
      }}
      onPointerCancel={(event) => {
        if (dragStartRef.current === null) return;
        const previous = dragStartRef.current;
        finishDrag(event.currentTarget, previous);
      }}
      onBlur={(event) => {
        if (dragStartRef.current !== null) finishDrag(event.currentTarget);
      }}
      onChange={(event) => props.onChange?.(Number(event.target.value))}
      onKeyUp={(event) => props.onChangeEnd?.(Number(event.currentTarget.value))}
      style={{
        position: 'absolute',
        inset: 0,
        width: '100%',
        height: '100%',
        margin: 0,
        opacity: 0,
        cursor: inactive ? 'not-allowed' : 'pointer',
      }}
    />
  );
}

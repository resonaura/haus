/* @jsxImportSource @gpuix/react */
/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { StyleDesc } from '@gpuix/react';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@gpuix/react/select';
import { colorToken } from '../ir/geometry.js';
import { resolveColorToCss, type RenderContext } from '../renderers/contract.js';
import type { HostSelectProps } from '../renderers/host.js';
import { GpuiVector } from './shape.js';

export function GpuiSelect({
  props,
  style,
  context,
}: {
  props: HostSelectProps;
  style: StyleDesc;
  context: RenderContext;
}) {
  // Hidden `SelectInput` instances emitted purely for HTML `<form>` submission have no form role
  // in GPUIX and must never mount a focusable or layout-occupying native `<Select>`.
  if (props.ariaHidden || props.tabIndex === -1 || style.pointerEvents === 'none') {
    return null;
  }

  const foreground = resolveColorToCss(colorToken('textPrimary'), context.theme, false);
  const muted = resolveColorToCss(colorToken('textMuted'), context.theme, false);
  const surface = resolveColorToCss(colorToken('surfaceElevated'), context.theme, false);
  const border = resolveColorToCss(colorToken('border'), context.theme, false);
  const hover = resolveColorToCss(colorToken('surfaceHover'), context.theme, false);
  const active = resolveColorToCss(colorToken('surfaceActive'), context.theme, false);

  // `styleFor` defaults to `flexDirection: 'column'`; extract container sizing onto `<Select>`
  // and keep `<SelectTrigger>` strictly horizontal so `<SelectValue>` never collapses vertically.
  const {
    display: _display,
    flexDirection: _flexDirection,
    width,
    minWidth,
    maxWidth,
    flexGrow,
    flexShrink,
    alignSelf,
    ...triggerStyle
  } = style;

  return (
    <Select
      value={props.value}
      disabled={props.disabled}
      items={props.options.map((option) => ({
        value: option.value,
        label: option.label,
        textValue: option.label,
      }))}
      onValueChange={props.onChange}
      style={{
        flexDirection: 'column',
        alignItems: 'stretch',
        ...(width !== undefined ? { width } : {}),
        ...(minWidth !== undefined ? { minWidth } : {}),
        ...(maxWidth !== undefined ? { maxWidth } : {}),
        ...(flexGrow !== undefined ? { flexGrow } : {}),
        ...(flexShrink !== undefined ? { flexShrink } : {}),
        ...(alignSelf !== undefined ? { alignSelf } : {}),
      }}
    >
      <SelectTrigger
        testId={props.id}
        aria-label={props.ariaLabel}
        disabled={props.disabled}
        style={{
          minHeight: typeof style.height === 'number' ? style.height : 34,
          paddingLeft: 10,
          paddingRight: 10,
          paddingTop: 6,
          paddingBottom: 6,
          borderRadius: 10,
          borderWidth: 1,
          borderColor: border,
          backgroundColor: surface,
          color: foreground,
          fontSize: 12.5,
          ...triggerStyle,
          display: 'flex',
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
        }}
      >
        <SelectValue
          placeholder="Select…"
          style={{
            minWidth: 0,
            flexGrow: 1,
            flexShrink: 1,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            lineClamp: 1,
            fontSize: style.fontSize ?? 12.5,
          }}
        />
        <GpuiVector
          props={{
            viewWidth: 24,
            viewHeight: 24,
            width: 14,
            height: 14,
            stroke: muted,
            strokeWidth: 2,
            ariaHidden: true,
            paths: [{ d: 'm6 9 6 6 6-6' }],
            style: { layout: { flexShrink: 0 } },
          }}
          context={context}
        />
      </SelectTrigger>
      <SelectContent
        style={{
          backgroundColor: surface,
          borderColor: border,
          borderWidth: 1,
          borderRadius: 12,
          paddingTop: 4,
          paddingBottom: 4,
          paddingLeft: 4,
          paddingRight: 4,
          gap: 2,
          color: foreground,
        }}
      >
        {props.options.map((option) => (
          <SelectItem
            key={option.value}
            value={option.value}
            disabled={option.disabled}
            style={(state) => ({
              paddingLeft: 10,
              paddingRight: 10,
              paddingTop: 6,
              paddingBottom: 6,
              borderRadius: 8,
              color: foreground,
              backgroundColor: state.selected ? active : state.highlighted ? hover : undefined,
            })}
          >
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

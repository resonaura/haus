/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import * as React from 'react';
import type {
  HostCanvasProps,
  HostCheckboxProps,
  HostFileInputProps,
  HostImageProps,
  HostLinkProps,
  HostProgressiveBlurProps,
  HostRangeInputProps,
  HostScrollViewProps,
  HostSelectProps,
  HostTextAreaProps,
  HostTextInputProps,
  HostVectorProps,
  HostVideoProps,
} from '../renderers/host.js';
import { sliderDetent } from '../controls/haptics.js';
import { useHausUi } from './context.js';
import { ForegroundContext } from './text/foreground.js';
import { resolveColorToCss } from '../renderers/contract.js';
import { composeStyles } from '../styles/sheet.js';

/** Blurs the content underneath, increasing the radius toward `edge` (`bottom` by default, or `top`). */
export function ProgressiveBlur({
  maxRadius,
  start = 0,
  edge = 'bottom',
  style,
}: Omit<HostProgressiveBlurProps, 'start'> & {
  readonly start?: number;
}): React.ReactElement | null {
  const ctx = useHausUi();
  if (ctx.viewport.reducedTransparency || !Number.isFinite(maxRadius) || maxRadius <= 0)
    return null;
  const props = {
    maxRadius: Math.min(32, maxRadius),
    start: Number.isFinite(start) ? Math.max(0, Math.min(0.99, start)) : 0,
    edge,
    style,
  };
  return ctx.contentHost.renderProgressiveBlur?.(props, ctx) ?? null;
}

/** Platform-neutral range input leaf delegated strictly to `UiHostAdapter`. */
export function RangeInput(props: HostRangeInputProps): React.ReactElement {
  const ctx = useHausUi();
  const position = React.useRef(sliderDetent(props.value, props.min, props.max, props.step));
  React.useEffect(() => {
    position.current = sliderDetent(props.value, props.min, props.max, props.step);
  }, [props.value, props.min, props.max, props.step]);
  const input = {
    ...props,
    onChange: (value: number) => {
      const next = sliderDetent(value, props.min, props.max, props.step);
      if (
        !props.disabled &&
        next !== undefined &&
        position.current !== undefined &&
        next !== position.current
      )
        ctx.haptics?.perform('detent');
      position.current = next;
      props.onChange?.(value);
    },
  };
  return ctx.contentHost.renderRangeInput?.(input, ctx) ?? ctx.host.renderRangeInput(input, ctx);
}

/** Platform-neutral text input leaf delegated strictly to `UiHostAdapter`. */
export function TextInput(props: HostTextInputProps): React.ReactElement {
  const ctx = useHausUi();
  if (ctx.contentHost.renderTextInput) return ctx.contentHost.renderTextInput(props, ctx);
  return ctx.host.renderTextInput(props, ctx);
}

/** Platform-neutral multi-line text area leaf delegated strictly to `UiHostAdapter`. */
export function TextArea(props: HostTextAreaProps): React.ReactElement {
  const ctx = useHausUi();
  return ctx.contentHost.renderTextArea?.(props, ctx) ?? ctx.host.renderTextArea(props, ctx);
}

/** Platform-neutral select leaf delegated strictly to `UiHostAdapter`. */
export function SelectInput(props: HostSelectProps): React.ReactElement {
  const ctx = useHausUi();
  return ctx.contentHost.renderSelect?.(props, ctx) ?? ctx.host.renderSelect(props, ctx);
}

/** Platform-neutral checkbox leaf delegated strictly to `UiHostAdapter`. */
export function CheckboxInput(props: HostCheckboxProps): React.ReactElement {
  const ctx = useHausUi();
  return ctx.host.renderCheckbox(props, ctx);
}

/** Platform-neutral file input leaf delegated strictly to `UiHostAdapter`. */
export function FileInput(props: HostFileInputProps): React.ReactElement {
  const ctx = useHausUi();
  return ctx.host.renderFileInput(props, ctx);
}

/** Platform-neutral scrollable viewport delegated strictly to `UiHostAdapter`. */
export function ScrollView(props: HostScrollViewProps): React.ReactElement {
  const ctx = useHausUi();
  return ctx.contentHost.renderScrollView?.(props, ctx) ?? ctx.host.renderScrollView(props, ctx);
}

/** Platform-neutral image leaf delegated strictly to `UiHostAdapter`. */
export function Image(props: HostImageProps): React.ReactElement {
  const ctx = useHausUi();
  return ctx.contentHost.renderImage?.(props, ctx) ?? ctx.host.renderImage(props, ctx);
}

/** Platform-neutral vector graphic leaf (QR matrices, charts, icons) delegated to `UiHostAdapter`. */
export function VectorGraphic(props: HostVectorProps): React.ReactElement {
  const ctx = useHausUi();
  const foreground = React.useContext(ForegroundContext);
  return ctx.contentHost.renderVector(
    foreground
      ? {
          ...props,
          stroke:
            props.stroke === 'currentColor'
              ? resolveColorToCss(foreground, ctx.theme, false)
              : props.stroke,
          style: composeStyles({ typography: { color: foreground } }, props.style),
        }
      : props,
    ctx,
  );
}

/** Platform-neutral video surface delegated strictly to `UiHostAdapter` (DOM video / native decoder texture). */
export function VideoSurface(props: HostVideoProps): React.ReactElement {
  const ctx = useHausUi();
  if (ctx.contentHost.renderVideo) return ctx.contentHost.renderVideo(props, ctx);
  return ctx.host.renderVideo(props, ctx);
}

/** Platform-neutral raster canvas surface delegated strictly to `UiHostAdapter` (DOM canvas / native GPU surface). */
export function CanvasSurface(props: HostCanvasProps): React.ReactElement {
  const ctx = useHausUi();
  return ctx.contentHost.renderCanvas?.(props, ctx) ?? ctx.host.renderCanvas(props, ctx);
}

/** Platform-neutral link leaf delegated strictly to `UiHostAdapter`. */
export function HausLink(props: HostLinkProps): React.ReactElement {
  const ctx = useHausUi();
  return ctx.contentHost.renderLink?.(props, ctx) ?? ctx.host.renderLink(props, ctx);
}

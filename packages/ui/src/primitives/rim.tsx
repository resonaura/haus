/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import * as React from 'react';
import { resolveStyleForViewport } from '../ir/node.js';
import type { HausUiContextValue } from './context.js';
import type { HostBoxProps, HostPressableProps } from '../renderers/host.js';
import { GlassRim } from './glass-rim.js';

function withRim<T extends HostBoxProps | HostPressableProps>(
  props: T,
  ctx: HausUiContextValue,
): T {
  const style = resolveStyleForViewport(props.style ?? {}, ctx.viewport.width);
  if (!style.glassRim || ctx.viewport.reducedTransparency) return props;
  const options = typeof style.glassRim === 'object' ? style.glassRim : {};
  const radius = options.radiusPx ?? style.corners?.topLeft;
  return {
    ...props,
    style: { ...props.style, layout: { position: 'relative', ...props.style?.layout } },
    children: (
      <>
        {props.children}
        <GlassRim
          key="style-rim"
          preset="card"
          radiusPx={radius}
          continuous={style.corners?.shape === 'superellipse'}
          {...options}
        />
      </>
    ),
  };
}

/** Adds an inert optical overlay within the existing surface, without a layout wrapper. */
export function renderBoxWithRim(props: HostBoxProps, ctx: HausUiContextValue) {
  return ctx.contentHost.renderBox(withRim(props, ctx), ctx);
}
export function renderPressableWithRim(props: HostPressableProps, ctx: HausUiContextValue) {
  return ctx.contentHost.renderPressable(withRim(props, ctx), ctx);
}

/* @jsxImportSource @gpuix/react */
/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import type { HostVectorProps } from '../renderers/host-media.js';
import type { RenderContext } from '../renderers/contract.js';
import { colorToken } from '../ir/geometry.js';
import { resolveColorToCss } from '../renderers/contract.js';
import { styleFor } from './style.js';
import { buildGpuiSvgSource } from './vector.js';

export function GpuiVector({
  props,
  context,
}: {
  readonly props: HostVectorProps;
  readonly context: RenderContext;
}) {
  const { id, width, height, stroke, ariaHidden, ariaLabel, style } = props;
  const resolved = style ? styleFor(style, context) : undefined;
  const rasterWidth =
    typeof width === 'number'
      ? width
      : typeof resolved?.width === 'number'
        ? resolved.width
        : props.viewWidth;
  const rasterHeight =
    typeof height === 'number'
      ? height
      : typeof resolved?.height === 'number'
        ? resolved.height
        : props.viewHeight;
  const source = buildGpuiSvgSource(
    props,
    props.preserveColors
      ? {
          width: rasterWidth * context.viewport.dpr,
          height: rasterHeight * context.viewport.dpr,
        }
      : undefined,
  );
  if (props.preserveColors && source)
    return (
      <img
        testId={id}
        src={`data:image/svg+xml;utf8,${encodeURIComponent(source)}`}
        objectFit={props.preserveAspectRatio === 'none' ? 'fill' : 'contain'}
        role={ariaHidden ? 'presentation' : 'img'}
        aria-label={ariaHidden ? undefined : ariaLabel}
        style={{
          ...resolved,
          width: typeof width === 'number' || width === '100%' ? width : resolved?.width,
          height: typeof height === 'number' || height === '100%' ? height : resolved?.height,
        }}
      />
    );
  return (
    <svg
      testId={id}
      source={source}
      role={ariaHidden ? 'presentation' : 'img'}
      aria-label={ariaHidden ? undefined : ariaLabel}
      style={{
        ...resolved,
        width: typeof width === 'number' || width === '100%' ? width : resolved?.width,
        height: typeof height === 'number' ? height : resolved?.height,
        color:
          stroke && stroke !== 'currentColor'
            ? stroke
            : (resolved?.color ??
              resolveColorToCss(colorToken('textPrimary'), context.theme, false)),
      }}
    />
  );
}

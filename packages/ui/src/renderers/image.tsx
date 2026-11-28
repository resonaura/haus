/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import type * as React from 'react';
import type { HostImageProps } from './host-media.js';
import type { RenderContext } from './contract.js';
import { compileStyleToReactCss } from './react-dom.js';

export function DomImage({
  props,
  context,
}: {
  readonly props: HostImageProps;
  readonly context: RenderContext;
}): React.ReactElement {
  const { style } = compileStyleToReactCss(props.style ?? {}, context);
  const filter = props.dropShadow
    ? `drop-shadow(${props.dropShadow.offsetX}px ${props.dropShadow.offsetY}px ${props.dropShadow.blurRadius}px ${props.dropShadow.color})`
    : style.filter;
  const mergedStyle: React.CSSProperties = {
    ...style,
    ...(props.objectFit ? { objectFit: props.objectFit } : {}),
    ...(filter !== undefined ? { filter } : {}),
  };
  return (
    <img
      id={props.id}
      className={props.className}
      src={props.src}
      alt={props.alt ?? ''}
      aria-hidden={props.ariaHidden}
      onLoad={
        props.onLoad
          ? (event) =>
              props.onLoad?.({
                width: event.currentTarget.naturalWidth,
                height: event.currentTarget.naturalHeight,
              })
          : undefined
      }
      data-haus-kind="image"
      style={mergedStyle}
    />
  );
}

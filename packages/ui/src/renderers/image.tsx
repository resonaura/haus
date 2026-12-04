/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import * as React from 'react';
import type { HostImageProps } from './host-media.js';
import type { RenderContext } from './contract.js';
import { compileStyleToReactCss } from './react-dom.js';
import { createDomPixelSampler } from './media/sample.js';

export function DomImage({
  props,
  context,
}: {
  readonly props: HostImageProps;
  readonly context: RenderContext;
}): React.ReactElement {
  const image = React.useRef<HTMLImageElement>(null);
  React.useEffect(() => {
    const node = image.current;
    const callback = props.onVisualSample;
    if (!node || !callback) return;
    const sample = createDomPixelSampler();
    const report = () => callback(sample(node));
    if (node.complete && node.naturalWidth > 0) report();
    node.addEventListener('load', report);
    return () => node.removeEventListener('load', report);
  }, [props.src, props.onVisualSample]);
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
      ref={image}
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

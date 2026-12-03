/*
 * Haus — A thoughtful home.
 * Copyright © 2026 Andrii Vynohradov. All rights reserved.
 * Licensed under the GNU General Public License v3.0 or later; see LICENSE.
 * SPDX-License-Identifier: GPL-3.0-or-later.
 */

import * as React from 'react';
import { BOX_SEMANTIC_TAG, buildDomBoxProps } from '../dom-helpers.js';
import type { HostBoxProps } from '../host.js';
import { assignRef } from '../scroll-handle.js';
import { useDomShaderBackdrop } from './manager.js';
import type { ResolvedShaderBackdrop } from './uniforms.js';

/** DOM Box bound to a live WGSL/GLSL SVG `<filter>` backdrop shader. */
export function DomShaderBox({
  props,
  mergedStyle,
  shaderId,
  shaderBackdrop,
}: {
  readonly props: HostBoxProps;
  readonly mergedStyle: React.CSSProperties;
  readonly shaderId?: string;
  readonly shaderBackdrop: ResolvedShaderBackdrop;
}): React.ReactElement {
  const elRef = React.useRef<HTMLElement | null>(null);
  useDomShaderBackdrop(elRef, shaderBackdrop);

  const tag = BOX_SEMANTIC_TAG[props.semantic ?? 'box'];
  const elementProps = buildDomBoxProps(props, mergedStyle, shaderId);
  elementProps.ref = React.useCallback(
    (node: HTMLElement | null) => {
      elRef.current = node;
      assignRef(props.boxRef, node);
    },
    [props.boxRef],
  );
  return tag === 'col'
    ? React.createElement(tag, elementProps)
    : React.createElement(tag, elementProps, props.children);
}

/** DOM Pressable `<button>` bound to a live WGSL/GLSL SVG `<filter>` backdrop shader. */
export function DomShaderPressable({
  shaderBackdrop,
  pressableRef,
  renderButton,
}: {
  readonly shaderBackdrop: ResolvedShaderBackdrop;
  readonly pressableRef?: React.Ref<unknown>;
  readonly renderButton: (ref: React.Ref<HTMLButtonElement>) => React.ReactElement;
}): React.ReactElement {
  const buttonRef = React.useRef<HTMLButtonElement | null>(null);
  useDomShaderBackdrop(buttonRef, shaderBackdrop);

  const combinedRef = React.useCallback(
    (node: HTMLButtonElement | null) => {
      buttonRef.current = node;
      assignRef(pressableRef, node);
    },
    [pressableRef],
  );

  return renderButton(combinedRef);
}

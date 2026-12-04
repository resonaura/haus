/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useCallback, useLayoutEffect, useRef, type ReactElement } from 'react';
import { useGpuix } from '@gpuix/react';
import type { HostBoxProps } from '../../renderers/host.js';
import { assignRef } from '../../renderers/scroll-handle.js';

/** Read retained window bounds without copying framebuffer pixels. */
export function GpuiMeasuredBounds({
  props,
  render,
}: {
  readonly props: HostBoxProps;
  readonly render: (props: HostBoxProps) => ReactElement;
}) {
  const { renderer } = useGpuix();
  const id = useRef<number | undefined>(undefined);
  const callback = useRef(props.onBoundsChange);
  callback.current = props.onBoundsChange;
  const ref = useCallback(
    (node: unknown) => {
      id.current =
        node && typeof node === 'object' && 'id' in node && typeof node.id === 'number'
          ? node.id
          : undefined;
      assignRef(props.boxRef, node);
    },
    [props.boxRef],
  );
  useLayoutEffect(() => {
    let previous = '';
    const measure = () => {
      const bounds =
        id.current === undefined ? undefined : renderer?.getElementBounds?.(id.current);
      if (!bounds) return;
      const key = `${bounds.x}:${bounds.y}:${bounds.width}:${bounds.height}`;
      if (key === previous) return;
      previous = key;
      callback.current?.(bounds);
    };
    measure();
    const timer = setInterval(measure, 125);
    return () => clearInterval(timer);
  }, [renderer, props.onBoundsChange]);
  return render({ ...props, boxRef: ref, onBoundsChange: undefined });
}

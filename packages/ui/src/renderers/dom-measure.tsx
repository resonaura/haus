/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { useCallback, useLayoutEffect, useRef, type ReactElement } from 'react';
import type { HostBoxProps } from './host.js';
import { assignRef } from './scroll-handle.js';

/** Allocate an observer only for surfaces that explicitly request layout measurements. */
export function DomMeasuredBox({
  props,
  render,
}: {
  readonly props: HostBoxProps;
  readonly render: (props: HostBoxProps) => ReactElement;
}) {
  const node = useRef<HTMLElement | null>(null);
  const callback = useRef(props.onLayout);
  useLayoutEffect(() => {
    callback.current = props.onLayout;
  });
  const ref = useCallback(
    (value: unknown) => {
      node.current = value instanceof HTMLElement ? value : null;
      assignRef(props.boxRef, value);
    },
    [props.boxRef],
  );
  useLayoutEffect(() => {
    const element = node.current;
    if (!element) return;
    let previousWidth = -1,
      previousHeight = -1;
    const publish = (width: number, height: number) => {
      if (width === previousWidth && height === previousHeight) return;
      previousWidth = width;
      previousHeight = height;
      callback.current?.({ width, height });
    };
    const measure = () => publish(element.offsetWidth, element.offsetHeight);
    measure();
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver((entries) => {
        const entry = entries[0],
          box = entry?.borderBoxSize?.[0];
        if (box) publish(box.inlineSize, box.blockSize);
        else measure();
      });
      observer.observe(element);
      return () => observer.disconnect();
    }
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, []);
  return render({ ...props, boxRef: ref, onLayout: undefined });
}

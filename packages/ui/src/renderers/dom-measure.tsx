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
  const boundsCallback = useRef(props.onBoundsChange);
  useLayoutEffect(() => {
    callback.current = props.onLayout;
    boundsCallback.current = props.onBoundsChange;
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
  useLayoutEffect(() => {
    if (!props.onBoundsChange) return;
    let previous = '';
    const measure = () => {
      const rect = node.current?.getBoundingClientRect();
      if (!rect) return;
      const key = `${rect.x}:${rect.y}:${rect.width}:${rect.height}`;
      if (key === previous) return;
      previous = key;
      boundsCallback.current?.({ x: rect.x, y: rect.y, width: rect.width, height: rect.height });
    };
    measure();
    const timer = setInterval(measure, 125);
    return () => clearInterval(timer);
  }, [props.onBoundsChange]);
  return render({ ...props, boxRef: ref, onLayout: undefined, onBoundsChange: undefined });
}

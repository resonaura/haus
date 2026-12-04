/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import { useLayoutEffect, useRef, useState } from 'react';
import { transparentColor } from '../../ir/geometry.js';
import { parseColorInput } from '../../tokens/controls.js';

type Rgba = readonly [number, number, number, number];
function channels(color: string | undefined): Rgba | undefined {
  const parsed = parseColorInput(color, transparentColor);
  if (parsed.kind === 'transparent') return [0, 0, 0, 0];
  if (parsed.kind === 'rgba') return [parsed.r, parsed.g, parsed.b, parsed.a];
  return undefined;
}

export function hoverColor(from: Rgba, to: Rgba, amount: number): string {
  const alpha = from[3] + (to[3] - from[3]) * amount;
  const rgb = [0, 1, 2].map((index) =>
    alpha <= 0
      ? 0
      : Math.round(
          ((from[index] ?? 0) * from[3] * (1 - amount) + (to[index] ?? 0) * to[3] * amount) / alpha,
        ),
  );
  return `rgba(${rgb.join(', ')}, ${Number(alpha.toFixed(4))})`;
}

/** Paint the fill on its own host; an animated overlay can otherwise cover sibling text. */
export function useHoverFill(
  base: string | undefined,
  hover: string | undefined,
  duration: number,
  disabled: boolean,
) {
  const [color, setColor] = useState(base);
  const current = useRef<Rgba>(channels(base) ?? [0, 0, 0, 0]);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const hovering = useRef(false);
  const from = channels(base),
    to = channels(hover);
  const enabled = !disabled && hover !== undefined && from !== undefined && to !== undefined;
  const stop = () => {
    clearTimeout(timer.current);
    timer.current = undefined;
  };
  useLayoutEffect(() => {
    stop();
    current.current = channels(hovering.current && !disabled ? hover : base) ?? [0, 0, 0, 0];
    setColor(hovering.current && !disabled ? hover : base);
    return stop;
  }, [base, hover, disabled]);
  const animate = (entering: boolean) => {
    hovering.current = entering;
    if (!enabled || !from || !to) return;
    stop();
    const start = current.current,
      target = entering ? to : from,
      at = performance.now();
    const tick = () => {
      const t = Math.min(1, (performance.now() - at) / duration);
      const progress = 1 - (1 - t) ** 3;
      const css = hoverColor(start, target, progress);
      current.current = channels(css) ?? target;
      setColor(css);
      if (t < 1) timer.current = setTimeout(tick, 16);
    };
    tick();
  };
  return { enabled, color, animate };
}

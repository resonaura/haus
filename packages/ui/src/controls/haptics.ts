/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

export * from '@haus/haptics';

/** Compare quantized positions, including a fractional final stop, never floating point noise. */
export function sliderDetent(
  value: number,
  min: number,
  max: number,
  step: number,
): number | undefined {
  if (![value, min, max, step].every(Number.isFinite) || step <= 0 || max <= min) return undefined;
  const stops = (max - min) / step;
  if (!Number.isFinite(stops) || stops > Number.MAX_SAFE_INTEGER) return undefined;
  return value >= max ? Math.ceil(stops - 1e-9) : Math.round((Math.max(min, value) - min) / step);
}

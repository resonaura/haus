/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import type { VibrationEffect } from './contracts.js';

/** Short, finite application effects only; never an unbounded/repeating vibrator job. */
export function parseVibrationEffect(value: unknown): VibrationEffect {
  if (typeof value !== 'object' || value === null) throw new Error('Invalid vibration effect.');
  const input = value as Record<string, unknown>;
  if (
    input.type === 'preset' &&
    ['click', 'double-click', 'tick', 'heavy-click'].includes(String(input.preset))
  )
    return {
      type: 'preset',
      preset: input.preset as 'click' | 'double-click' | 'tick' | 'heavy-click',
    };
  if (
    input.type !== 'waveform' ||
    !Array.isArray(input.segments) ||
    input.segments.length < 1 ||
    input.segments.length > 32
  )
    throw new Error('Invalid vibration effect.');
  let duration = 0,
    audible = false;
  const segments = input.segments.map((item: unknown) => {
    if (typeof item !== 'object' || item === null) throw new Error('Invalid vibration segment.');
    const { durationMs, amplitude } = item as Record<string, unknown>;
    if (
      typeof durationMs !== 'number' ||
      !Number.isInteger(durationMs) ||
      durationMs < 1 ||
      durationMs > 250 ||
      typeof amplitude !== 'number' ||
      !Number.isFinite(amplitude) ||
      amplitude < 0 ||
      amplitude > 1
    )
      throw new Error('Invalid vibration segment.');
    duration += durationMs;
    audible ||= amplitude > 0;
    return { durationMs, amplitude };
  });
  if (duration > 500 || !audible) throw new Error('Vibration effect exceeds its limits.');
  return { type: 'waveform', segments };
}
